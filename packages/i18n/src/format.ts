// src/i18n/format.ts — formateo del perfil i18n (U20/ADR-0074)
//
// Subconjunto ECMA-402 DOM-free: la misma salida por locale en web,
// QuickJS y Hermes porque el cómputo es 100% JS sobre LocaleData — sin
// Intl, sin dependencia del ICU del host. Contrato verificado por
// tests/i18n/corpus.json (referencia V8-Intl) en tests/unit + parity.
//
// Perfil:
//   number(v, {style})   — decimal | percent | currency (curFrac de divisa)
//   date(ms, {dateStyle|timeStyle, tzOffsetMinutes}) — short..full/short
//   plural(n)            — categoría CLDR (data.plural, reglas "&"/",")
//   dir()                — ltr|rtl del locale
// Fracción decimal: se conserva la precisión visible del input (como
// Intl por defecto) salvo currency (curFrac) y percent (enteros si el
// valor×100 lo es).

import type { LocaleData } from "./data";
import { zoneOffsetMinutes } from "./zones";
import { CURRENCY_SYMBOLS } from "./data";

// ── número ──────────────────────────────────────────────────────────

function toDigits(s: string, digits: string): string {
    if (!digits) return s;
    let out = "";
    for (const ch of s) {
        const c = ch.charCodeAt(0);
        out += c >= 48 && c <= 57 ? digits[c - 48] : ch;
    }
    return out;
}

/** Parte entera con separadores: solo agrupa si el grupo más a la
 *  izquierda tiene ≥ minGroup dígitos (es: 1234→"1234", 12345→"12.345"). */
function group3(intPart: string, sep: string, minGroup: number): string {
    if (intPart.length <= 3 + minGroup - 1) return intPart;
    let out = "";
    for (let i = 0; i < intPart.length; i++) {
        if (i > 0 && (intPart.length - i) % 3 === 0) out += sep;
        out += intPart[i];
    }
    return out;
}

/**
 * Descompone v en signo/dígitos preservando precisión visible: usa la
 * representación decimal de JS (v.toString) que da los dígitos mínimos
 * exactos para doubles normales del perfil (monedas, porcentajes,
 * conteos). Exponenciales caen a fixed de 20 dígitos.
 */
function decimalDigits(v: number): { neg: boolean; int: string; frac: string } {
    const neg = v < 0 || Object.is(v, -0);
    const abs = Math.abs(v);
    const s = String(abs);
    let int: string, frac = "";
    if (s.indexOf("e") >= 0 || s.indexOf("E") >= 0) {
        const f = abs.toFixed(20);
        const dot = f.indexOf(".");
        int = dot < 0 ? f : f.slice(0, dot);
        frac = dot < 0 ? "" : f.slice(dot + 1).replace(/0+$/, "");
    } else {
        const dot = s.indexOf(".");
        int = dot < 0 ? s : s.slice(0, dot);
        frac = dot < 0 ? "" : s.slice(dot + 1);
    }
    return { neg, int, frac };
}

function formatAbs(
    v: number, ld: LocaleData, minFrac: number, maxFrac: number,
): string {
    const { int, frac } = decimalDigits(v);
    let f = frac.slice(0, maxFrac);
    while (f.length < minFrac) f += "0";
    const i = group3(int, ld.group, ld.minGroup);
    return toDigits(f ? i + ld.decimal + f : i, ld.digits);
}

export interface NumberOpts {
    style?: "decimal" | "percent" | "currency";
    currency?: string;
    /** Símbolo alternativo si la tabla no conoce la divisa. */
    currencySymbol?: string;
    minFractionDigits?: number;
    maxFractionDigits?: number;
}

export function formatNumber(v: number, ld: LocaleData, opts?: NumberOpts): string {
    if (!Number.isFinite(v)) return toDigits(String(v), ld.digits);
    const o = opts ?? {};
    const style = o.style ?? "decimal";
    if (style === "percent") {
        const body = formatAbs(v * 100, ld, o.minFractionDigits ?? 0, o.maxFractionDigits ?? 0);
        const signed = applySign(v, body, ld);
        return ld.pctPattern.replace("{n}", signed);
    }
    if (style === "currency") {
        const min = o.minFractionDigits ?? ld.curFrac;
        const max = o.maxFractionDigits ?? ld.curFrac;
        const body = formatAbs(v, ld, min, max);
        const signed = applySign(v, body, ld);
        const cur = o.currency ?? ld.defCur;
        const sym = o.currencySymbol ?? CURRENCY_SYMBOLS[cur] ?? cur;
        return ld.curPattern.replace("{n}", signed).replace("{c}", sym);
    }
    const body = formatAbs(v, ld, o.minFractionDigits ?? 0, o.maxFractionDigits ?? 20);
    return applySign(v, body, ld);
}

function applySign(v: number, body: string, ld: LocaleData): string {
    const neg = v < 0 || Object.is(v, -0);
    return (neg ? ld.minus : "") + body;
}

// ── fecha ───────────────────────────────────────────────────────────

export interface DateOpts {
    dateStyle?: "short" | "medium" | "long" | "full";
    timeStyle?: "short";
    /** Minutos a sumar a UTC para la hora civil local (UTC+2 → +120). */
    tzOffsetMinutes?: number;
    /** Zona IANA de la tabla acotada (ADR §3.12) — el desfase se
     *  resuelve por instante con sus reglas DST. Ignorada si se da
     *  `tzOffsetMinutes` explícito (el número gana al nombre). */
    zone?: string;
}

/** Campos de un patrón CLDR: letra → run count; resto → literal. */
function* patternTokens(pat: string): Generator<{ f?: string; n?: number; lit?: string }> {
    let i = 0;
    while (i < pat.length) {
        const ch = pat[i];
        if (ch === "'") {
            // Literal citado: 'texto' (y '' → ').
            const end = pat.indexOf("'", i + 1);
            if (end < 0) { yield { lit: pat.slice(i + 1) }; return; }
            yield { lit: pat.slice(i + 1, end) };
            i = end + 1;
        } else if (/[a-zA-Z]/.test(ch)) {
            let n = 1;
            while (pat[i + n] === ch) n++;
            yield { f: ch, n };
            i += n;
        } else {
            let j = i;
            while (j < pat.length && !/[a-zA-Z']/.test(pat[j])) j++;
            yield { lit: pat.slice(i, j) };
            i = j;
        }
    }
}

const WEEKDAYS_SUNDAY0 = (d: Date) => d.getUTCDay();

export function formatDate(ms: number, ld: LocaleData, opts?: DateOpts): string {
    const o = opts ?? {};
    const off = o.tzOffsetMinutes
        ?? (o.zone !== undefined ? zoneOffsetMinutes(o.zone, ms) : undefined)
        ?? 0;
    const shift = off * 60000;
    const d = new Date(ms + shift);
    const pat = o.dateStyle ? ld.date[o.dateStyle] : o.timeStyle ? ld.time : ld.date.short;
    if (!pat) return "";
    let out = "";
    for (const t of patternTokens(pat)) {
        if (t.lit !== undefined) { out += t.lit; continue; }
        const f = t.f!, n = t.n!;
        switch (f) {
            case "y":
                out += toDigits(n === 2 ? String(d.getUTCFullYear() % 100).padStart(2, "0")
                    : String(d.getUTCFullYear()), ld.digits);
                break;
            case "M":
                if (n >= 4) out += ld.months[0][d.getUTCMonth()];
                else if (n === 3) out += ld.months[1][d.getUTCMonth()];
                else out += toDigits(String(d.getUTCMonth() + 1).padStart(n, "0"), ld.digits);
                break;
            case "d":
                out += toDigits(String(d.getUTCDate()).padStart(n, "0"), ld.digits);
                break;
            case "E":
                out += ld.days[WEEKDAYS_SUNDAY0(d)];
                break;
            case "H":
                out += toDigits(String(d.getUTCHours()).padStart(n, "0"), ld.digits);
                break;
            case "h": {
                const h = d.getUTCHours() % 12 || 12;
                out += toDigits(String(h).padStart(n, "0"), ld.digits);
                break;
            }
            case "m":
                out += toDigits(String(d.getUTCMinutes()).padStart(n, "0"), ld.digits);
                break;
            case "s":
                out += toDigits(String(d.getUTCSeconds()).padStart(n, "0"), ld.digits);
                break;
            case "a":
                out += ld.ampm[d.getUTCHours() < 12 ? 0 : 1];
                break;
            default:
                out += f.repeat(n);
        }
    }
    return out;
}

// ── plural ──────────────────────────────────────────────────────────

/** Operandos CLDR: n=abs, i=entero, v=dígitos fracción visibles. */
function pluralOperands(n: number): Record<string, number> {
    const { int, frac } = decimalDigits(n);
    return { n: Math.abs(n), i: parseInt(int, 10) || 0, v: frac.length };
}

function matchClause(opv: Record<string, number>, clause: string): boolean {
    const m = /^([niv])(?:%(\d+))?(!?=)(.+)$/.exec(clause);
    if (!m) return false;
    const val = m[2] ? opv[m[1]] % parseInt(m[2], 10) : opv[m[1]];
    const want = m[4].split(",").some((r) => {
        const range = r.split("..");
        return range.length === 2
            ? val >= parseInt(range[0], 10) && val <= parseInt(range[1], 10)
            : val === parseInt(r, 10);
    });
    return m[3] === "!=" ? !want : want;
}

export function selectPlural(n: number, ld: LocaleData): string {
    const opv = pluralOperands(n);
    for (const rule of ld.plural) {
        if (!rule.when) return rule.cat;
        const ok = rule.when.split("&").every((cl) => matchClause(opv, cl));
        if (ok) return rule.cat;
    }
    return "other";
}
