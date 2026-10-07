// cli/gen-zones.mjs — genera packages/i18n/src/zones.gen.ts desde la
// base IANA del sistema (TZif v2 de /usr/share/zoneinfo, TZDIR env
// override). Sustituye la tabla de reglas mantenida a mano (las reglas
// de zona cambian por ley — ya produjo un bug de lastSundayMs).
//
// Por cada zona del set curado emite:
//   std   — offset estándar en minutos (ttinfo no-DST más reciente)
//   trans — pares [unixSec, offsetMin] ordenados: cada cambio real de
//           offset registrado en la TZif desde CUTOFF, más la extensión
//           del footer POSIX (regla M m.w.d) hasta EXTEND_UNTIL.
//
// Más allá de la última transición se aplica el último offset (clamp);
// antes de la primera, `std`.
//
// Uso: bun cli/gen-zones.mjs [--check]   (--check: solo verifica drift)

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = fileURLToPath(new URL(".", import.meta.url));
const root = resolve(__dirname, "..");
const args = process.argv.slice(2);

const TZDIR = process.env.TZDIR ?? "/usr/share/zoneinfo";
const OUT = join(root, "packages/i18n/src/zones.gen.ts");
const CUTOFF_SEC = 0;                 // 1970-01-01 UTC
const EXTEND_UNTIL_YEAR = 2100;       // extensión vía footer POSIX

// Set curado — el contrato i18n es "perfil mínimo", no la tzdb entera
// (mismo criterio que LOCALE_DATA). Añadir zonas = añadir líneas aquí.
const ZONES = [
    "UTC",
    "Europe/London", "Europe/Madrid", "Europe/Paris", "Europe/Berlin",
    "Europe/Lisbon", "Atlantic/Canary",
    "America/New_York", "America/Chicago", "America/Denver",
    "America/Los_Angeles",
];

function parseTzif(buf, name) {
    if (buf.length < 44 || buf.toString("latin1", 0, 4) !== "TZif") {
        throw new Error(`${name}: no es un TZif`);
    }
    const ver = buf.readUInt8(4);
    // v1: bloque de 32 bits tras el header de 44B; v2+: repetido con
    // contadores propios y tiempos de 64 bits + footer POSIX.
    let off = 44;
    const readCounts = (o) => ({
        isutcnt: buf.readUInt32BE(o + 20),
        ttisstdcnt: buf.readUInt32BE(o + 24),
        leapcnt: buf.readUInt32BE(o + 28),
        timecnt: buf.readUInt32BE(o + 32),
        typecnt: buf.readUInt32BE(o + 36),
        charcnt: buf.readUInt32BE(o + 40),
    });
    let c = readCounts(0);
    const blockSize = (cc, wide) =>
        cc.timecnt * (wide ? 8 : 4) + cc.timecnt + cc.typecnt * 6 +
        cc.charcnt + cc.leapcnt * (wide ? 12 : 8) + cc.ttisstdcnt + cc.isutcnt;
    if (ver >= 2) {
        off += blockSize(c, false);
        c = readCounts(off);
        off += 44;
    }
    const times = [];
    for (let i = 0; i < c.timecnt; i++, off += 8) {
        times.push(Number(ver >= 2 ? buf.readBigInt64BE(off) : BigInt(buf.readInt32BE(off))));
    }
    const idx = [];
    for (let i = 0; i < c.timecnt; i++, off += 1) idx.push(buf.readUInt8(off));
    const tt = [];
    for (let i = 0; i < c.typecnt; i++, off += 6) {
        tt.push({ gmtoff: buf.readInt32BE(off), isdst: buf.readUInt8(off + 4) });
    }
    off += c.charcnt + c.leapcnt * (ver >= 2 ? 12 : 8) +
        c.ttisstdcnt + c.isutcnt;
    // Footer POSIX entre saltos de línea (v2+).
    let footer = null;
    if (ver >= 2) {
        const end = buf.indexOf(0x0a, off + 1);
        if (buf[off] === 0x0a && end > off) {
            footer = buf.toString("latin1", off + 1, end);
        }
    }
    const trans = [];
    for (let i = 0; i < c.timecnt; i++) {
        if (times[i] < CUTOFF_SEC) continue;
        trans.push([times[i], Math.round(tt[idx[i]].gmtoff / 60)]);
    }
    // Último ttinfo no-DST como estándar de referencia.
    let std = 0;
    for (let i = tt.length - 1; i >= 0; i--) {
        if (!tt[i].isdst) { std = Math.round(tt[i].gmtoff / 60); break; }
    }
    return { std, trans, footer };
}

// Footer POSIX: STDoffDST[off],M<mes>.<semana>.<dow>[/hora],M...[/hora]
// Los offsets POSIX son "oeste positivo" — signo invertido al nuestro.
const FOOTER_RE = /^([A-Za-z]{3,}|<[^>]+>)([+-]?\d+(?::\d+(?::\d+)?)?)(?:([A-Za-z]{3,}|<[^>]+>)([+-]?\d+(?::\d+(?::\d+)?)?)?)?,(M\d+\.\d\.\d(?:\/[+-]?\d+(?::\d+)?)?),(M\d+\.\d\.\d(?:\/[+-]?\d+(?::\d+)?)?)/;

const parsePosixOffset = (s) => {
    const m = /^([+-]?)(\d+)(?::(\d+))?(?::(\d+))?/.exec(s);
    const v = Number(m[2]) * 60 + Number(m[3] ?? 0) + Number(m[4] ?? 0) / 60;
    return Math.round((m[1] === "-" ? 1 : -1) * v);
};
const parseRule = (s) => {
    const [mwd, t] = s.split("/");
    const [, mo, w, d] = /M(\d+)\.(\d)\.(\d)/.exec(mwd).map(Number);
    return { mo, w, d, min: t === undefined ? 120 : parsePosixOffset(t) * -1 };
};

/** Día de la transición M m.w.d (0=domingo) en `year`, como ms UTC del
 *  mediodía (la hora local se aplica en el caller con el offset previo). */
function ruleDayMs(year, mo, w, d) {
    const DAY = 86400000;
    const first = Date.UTC(year, mo - 1, 1);
    const firstDow = new Date(first).getUTCDay();
    let day = 1 + ((d - firstDow + 7) % 7) + (w - 1) * 7;
    const dim = new Date(Date.UTC(year, mo, 0)).getUTCDate();
    if (day > dim) day -= 7;                    // w=5 = última ocurrencia
    return first + (day - 1) * DAY;
}

function extendWithPosix(zone, untilYear) {
    if (!zone.footer) return;
    const m = FOOTER_RE.exec(zone.footer.trim());
    if (!m || !m[3]) return;                    // sin DST en el footer
    const stdMin = parsePosixOffset(m[2]);
    const dstMin = m[4] === undefined ? stdMin + 60 : parsePosixOffset(m[4]);
    const start = parseRule(m[5]);
    const end = parseRule(m[6]);
    const last = zone.trans.length ? zone.trans[zone.trans.length - 1][0] : 0;
    const y0 = Math.max(new Date(last * 1000).getUTCFullYear() + 1, 1970);
    for (let y = y0; y <= untilYear; y++) {
        // La hora de la regla es local-wall antes del cambio:
        // start cuenta en offset estándar, end en offset DST.
        const onSec = (ruleDayMs(y, start.mo, start.w, start.d)
            + start.min * 60000 - stdMin * 60000) / 1000;
        const offSec = (ruleDayMs(y, end.mo, end.w, end.d)
            + end.min * 60000 - dstMin * 60000) / 1000;
        if (onSec * 1000 > last) zone.trans.push([onSec, dstMin]);
        if (offSec * 1000 > last) zone.trans.push([offSec, stdMin]);
    }
    zone.trans.sort((a, b) => a[0] - b[0]);
}

const ziFile = join(TZDIR, "tzdata.zi");
const tzVersion = existsSync(ziFile)
    ? (/^# version (\S+)/m.exec(readFileSync(ziFile, "utf8")) ?? [])[1]
    : "desconocida";

const zones = {};
for (const name of ZONES) {
    const path = join(TZDIR, name);
    if (!existsSync(path)) throw new Error(`zona sin TZif en ${TZDIR}: ${name}`);
    const z = parseTzif(readFileSync(path), name);
    extendWithPosix(z, EXTEND_UNTIL_YEAR);
    zones[name] = { std: z.std, trans: z.trans };
}

const lines = [
    `// Generated by cli/gen-zones.mjs from tzdata ${tzVersion} (${TZDIR}) — do not edit.`,
    `// Transiciones reales de la TZif v2 + extensión del footer POSIX hasta`,
    `// ${EXTEND_UNTIL_YEAR}; antes de la primera transición aplica \`std\`, tras`,
    `// la última, clamp al último offset. Regenerar: bun run gen:zones.`,
    ``,
    `export type ZoneData = {`,
    `    /** Offset estándar en minutos respecto a UTC. */`,
    `    std: number;`,
    `    /** [unixSegundos, offsetMinutos] ordenado — offset vigente DESDE ese instante. */`,
    `    trans: ReadonlyArray<readonly [number, number]>;`,
    `};`,
    ``,
    `export const ZONE_TZDATA_VERSION = ${JSON.stringify(tzVersion)};`,
    ``,
    `export const ZONES: Record<string, ZoneData> = {`,
];
for (const [name, z] of Object.entries(zones)) {
    const pairs = z.trans.map(([t, o]) => `[${t},${o}]`).join(",");
    lines.push(`    ${JSON.stringify(name)}: { std: ${z.std}, trans: [${pairs}] },`);
}
lines.push("};", "");
const out = lines.join("\n");

const checkOnly = args.includes("--check");
if (checkOnly) {
    if (existsSync(OUT) && readFileSync(OUT, "utf8") === out) {
        console.log("[gen-zones] zones.gen.ts al día");
        process.exit(0);
    }
    console.error("[gen-zones] zones.gen.ts desactualizado — corre bun run gen:zones");
    process.exit(1);
}
writeFileSync(OUT, out);
const total = Object.values(zones).reduce((n, z) => n + z.trans.length, 0);
console.log(`[gen-zones] ${OUT} — ${Object.keys(zones).length} zonas, ${total} transiciones, tzdata ${tzVersion}`);
