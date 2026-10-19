#!/usr/bin/env bun
// cli/sdui.mjs — herramientas del dialecto SDUI (ADR-0182, P2 del diseño
// SDUI.md): vocabulario para el agente + validación + lowering local.
//
//   bun cli/elur.mjs sdui catalog [--json]   → vocabulario (catálogo +
//                                              capabilities + versiones)
//   bun cli/elur.mjs sdui validate <file>    → diagnósticos del envelope
//   bun cli/elur.mjs sdui lower <file>       → IRDocument bajado (stdout)
//   bun cli/elur.mjs sdui serve <file>       → payload del wire por perfil
//                                             (--platform, --plain)
//   bun cli/elur.mjs sdui keygen --out <pfx> → par ed25519 (pfx.key/pfx.pub)
//   bun cli/elur.mjs sdui sign <file> --key <pem> → envelope firmado
//   --pubkey <x-b64url|fichero> --require-sig → exige+verifica firma
//
// Diagnósticos: una línea JSON por diagnóstico con --json (NDJSON,
// ADR-0106); sin --json, listado legible. Exit 0 = ok, 1 = errores.

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import {
    createPrivateKey, createPublicKey, generateKeyPairSync, sign as
        cryptoSign, verify as cryptoVerify,
} from "node:crypto";
import { spawnSync, execFileSync } from "node:child_process";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";

import { ELEMENT_CATALOG } from "../src/ir/catalog.ts";
import { IR_VERSION } from "../src/ir/schema.ts";
import { SEMANTICS_VERSION } from "../src/ir/semantics.ts";
import { PROPS_CAPABILITY } from "../src/ir/schema.ts";
import {
    SDUI_VERSION, mountEnvelope, serveEnvelope, sigPayload,
    validateEnvelope, verifyEnvelopeSignature, applyPlatformFallbacks,
    irToOracleInput, layoutRules, a11yRules, parseOracleRects,
} from "../src/sdui/index.ts";
import { CAPABILITY_PLATFORMS } from "../src/ir/schema.ts";
import { createReconciler } from "../src/reconciler/reconciler.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const sub = args[0];
const asJson = args.includes("--json");
const isStatic = args.includes("--static");

const die = (msg) => { console.error(msg); process.exit(2); };

const flag = (name) => {
    const i = args.indexOf("--" + name);
    return i >= 0 ? args[i + 1] : undefined;
};
const VALUE_FLAGS = new Set(["manifest", "platform", "profile",
    "viewport", "platforms", "tol", "out", "key", "pubkey", "dir"]);
const file = args.find((a, i) => i > 0 && !a.startsWith("--") &&
    !VALUE_FLAGS.has(args[i - 1]?.slice(2)));

const manifestFile = flag("manifest");
const platform = flag("platform");
if (platform && !CAPABILITY_PLATFORMS.includes(platform)) {
    die(`[sdui] plataforma desconocida: ${platform} ` +
        `(${CAPABILITY_PLATFORMS.join("/")})`);
}
const manifest = manifestFile
    ? JSON.parse(readFileSync(resolve(manifestFile), "utf-8"))
    : undefined;
const requireSig = args.includes("--require-sig");
const pubkeyArg = flag("pubkey");
const readPubkey = () => {
    if (!pubkeyArg) return null;
    return existsSync(resolve(pubkeyArg))
        ? readFileSync(resolve(pubkeyArg), "utf-8").trim()
        : pubkeyArg;
};
const pubkey = readPubkey();
if (requireSig && !pubkey) {
    die("[sdui] --require-sig exige --pubkey <x-base64url|fichero>");
}
const vopts = { manifest, platform, requireSig };

/** VerifyFn inyectable — node:crypto ed25519 (servidor/CLI).
 *  Verifica contra la clave ESPERADA (--pubkey), nunca la que el
 *  envelope declara — sig.key debe coincidir además. */
const makeVerifier = (expected) => (payload, sig) => {
    if (expected && sig.key !== expected) return false;
    return cryptoVerify(null, Buffer.from(payload, "utf8"),
        createPublicKey({
            key: { kty: "OKP", crv: "Ed25519", x: sig.key },
            format: "jwk",
        }),
        Buffer.from(sig.sig, "base64url"));
};

function printDiag(d) {
    if (asJson) {
        console.log(JSON.stringify(d));
        return;
    }
    const where = d.nodeId ? ` @${d.nodeId}` : "";
    console.log(`${d.severity.toUpperCase()} ${d.rule}${where} [${d.class}] ${d.message}`);
    if (d.expected !== undefined) console.log(`    expected: ${d.expected}`);
    if (d.actual !== undefined) console.log(`    actual:   ${d.actual}`);
    if (d.hint) console.log(`    hint:     ${d.hint}`);
}

if (sub === "keygen") {
    const out = flag("out") ?? "sdui";
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const x = publicKey.export({ format: "jwk" }).x;
    writeFileSync(`${out}.key`, privateKey.export({
        format: "pem", type: "pkcs8",
    }));
    writeFileSync(`${out}.pub`, x + "\n");
    console.log(`keygen → ${out}.key (pkcs8 pem) + ${out}.pub (x=${x})`);
    process.exit(0);
}

if (sub === "sign") {
    if (!file) die("uso: sdui sign <envelope.json> --key <pfx.key|pem>");
    const keyFile = flag("key");
    if (!keyFile) die("uso: sdui sign <envelope.json> --key <pfx.key>");
    const env = JSON.parse(readFileSync(resolve(file), "utf-8"));
    const priv = createPrivateKey(readFileSync(resolve(keyFile), "utf-8"));
    const pub = createPublicKey(priv)
        .export({ format: "jwk" }).x;
    const payload = sigPayload(env);
    const sig = cryptoSign(null, Buffer.from(payload, "utf8"), priv)
        .toString("base64url");
    env.sig = { alg: "ed25519", key: pub, sig };
    // ADR-0185 — kid en sig (rotación/revocación por keyring del
    // cliente); seq/notAfter quedan cubiertos por la firma (viven en
    // el envelope, no en sigPayload−sig).
    const kid = flag("kid");
    if (kid) env.sig.kid = kid;
    console.log(JSON.stringify(env, null, asJson ? 0 : 2));
    process.exit(0);
}

if (sub === "catalog") {
    const vocab = {
        ir: IR_VERSION,
        sdui: SDUI_VERSION,
        sem: SEMANTICS_VERSION,
        nodes: ELEMENT_CATALOG,
        props: PROPS_CAPABILITY,
        exprOps: ["lit", "ref", "not", "and", "or", "eq", "neq",
            "lt", "lte", "gt", "gte", "add", "sub", "mul", "div", "mod",
            "concat", "if", "get", "len"],
        intents: ["module", "set", "emit", "nav", "send"],
        wrappers: ["when", "switch"],
    };
    console.log(JSON.stringify(vocab, null, asJson ? 0 : 2));
    process.exit(0);
}

if (sub === "validate" || sub === "lower") {
    if (!file) die(`uso: sdui ${sub} <envelope.json> [--json]`);
    let env;
    try {
        env = JSON.parse(readFileSync(resolve(file), "utf-8"));
    } catch (e) {
        die(`[sdui] no se pudo leer/parsear ${file}: ${e.message}`);
    }
    const { ok, diagnostics } = validateEnvelope(env, vopts);
    if (requireSig) {
        const v = await verifyEnvelopeSignature(env, makeVerifier(pubkey));
        // Dedup por rule+message: validate ya chequeó la forma del sig
        const seen = new Set(diagnostics.map((d) => d.rule + d.message));
        diagnostics.push(...v.diagnostics
            .filter((d) => !seen.has(d.rule + d.message)));
    }
    const okAll = ok && diagnostics.every((d) => d.severity !== "error");
    for (const d of diagnostics) printDiag(d);
    if (sub === "validate") {
        if (diagnostics.length === 0 && !asJson) {
            console.log("OK — sin diagnósticos");
        }
        process.exit(okAll ? 0 : 1);
    }
    if (!okAll) process.exit(1);
    // lower: la mitad "compilador" del bucle — emite el IRDocument al
    // IR_VERSION vigente. `--static` = camino del gateway: evalúa los
    // condicionales una vez y emite IR plano sin derivadas.
    const mounted = mountEnvelope(env, {},
        { ...vopts, mode: isStatic ? "static" : "live" });
    for (const d of mounted.diagnostics) {
        console.error(JSON.stringify(d));
    }
    console.log(JSON.stringify(mounted.document, null, asJson ? 0 : 2));
    process.exit(0);
}

if (sub === "serve") {
    if (!file) die("uso: sdui serve <envelope.json> --platform <p> " +
        "[--profile <perfil.json>] [--plain] [--manifest <m.json>]");
    let env;
    try {
        env = JSON.parse(readFileSync(resolve(file), "utf-8"));
    } catch (e) {
        die(`[sdui] no se pudo leer/parsear ${file}: ${e.message}`);
    }
    // Perfil: --profile lleva el JSON completo; sin él, el cliente se
    // asume con dialecto (ir+sdui vigentes). --plain = cliente IR plano.
    const profileFile = flag("profile");
    const profile = profileFile
        ? JSON.parse(readFileSync(resolve(profileFile), "utf-8"))
        : {
            platform: platform ?? "web",
            ir: IR_VERSION,
            sdui: args.includes("--plain") ? undefined : SDUI_VERSION,
        };
    try {
        if (requireSig) {
            const v = await verifyEnvelopeSignature(
                env, makeVerifier(pubkey));
            if (!v.ok) {
                for (const d of v.diagnostics) printDiag(d);
                process.exit(1);
            }
        }
        const r = serveEnvelope(env, profile, { manifest, requireSig });
        for (const d of r.diagnostics) printDiag(d);
        const payload = r.mode === "live"
            ? { mode: "live", envelope: r.envelope }
            : { mode: "static", document: r.document };
        console.log(JSON.stringify(payload, null, asJson ? 0 : 2));
        process.exit(0);
    } catch (e) {
        for (const d of e.diagnostics ?? []) printDiag(d);
        console.error(e.message);
        process.exit(1);
    }
}

// ── Carriles P2 del bucle del agente (ADR-0182) ──────────────────────
// render/inspect corren el MISMO Yoga vendored + applyStyleProp de los
// hosts (native/layout-oracle) — rects de cajas fieles; rects `est`
// usan medida de texto estimada (src/sdui/oracle.ts §contrato).

const ORACLE_DIR = join(__dirname, "../native/layout-oracle");
const ORACLE_BIN = join(ORACLE_DIR, "build/yoga_oracle");

function ensureOracle() {
    if (existsSync(ORACLE_BIN)) return;
    console.error("[sdui] compilando yoga_oracle (vendored, host-side)…");
    execFileSync("cmake", ["-B", "build", "-S", ORACLE_DIR],
        { cwd: ORACLE_DIR, stdio: "inherit" });
    execFileSync("cmake", ["--build", "build"],
        { cwd: ORACLE_DIR, stdio: "inherit" });
}

function runOracle(lines) {
    ensureOracle();
    const r = spawnSync(ORACLE_BIN, [],
        { input: lines.join("\n") + "\n", encoding: "utf8" });
    if (r.status !== 0) {
        die(`[sdui] yoga_oracle exit=${r.status}: ${r.stderr}`);
    }
    return parseOracleRects(r.stdout);
}

function viewport() {
    const m = (flag("viewport") ?? "390x844").match(/^(\d+)x(\d+)$/);
    if (!m) die("[sdui] --viewport WxH (p.ej. 390x844)");
    return { w: +m[1], h: +m[2] };
}

function loadEnv() {
    if (!file) die(`uso: sdui ${sub} <envelope.json> [--json]`);
    try {
        return JSON.parse(readFileSync(resolve(file), "utf-8"));
    } catch (e) {
        die(`[sdui] no se pudo leer/parsear ${file}: ${e.message}`);
    }
}

function mounted(env, opts) {
    try {
        return mountEnvelope(env, {},
            { ...vopts, ...opts, mode: isStatic ? "static" : "live" });
    } catch (e) {
        for (const d of e.diagnostics ?? []) printDiag(d);
        die(`[sdui] ${e.message}`);
    }
}

/** Envelope → mount → oracle → {input, rects} listos para reglas. */
function renderMounted(m, vp) {
    const input = irToOracleInput(m.document.root, m.signals, vp);
    return { input, rects: runOracle(input.lines) };
}

if (sub === "render" || sub === "inspect") {
    const env = loadEnv();
    const m = mounted(env);
    const vp = viewport();
    const { input, rects } = renderMounted(m, vp);
    const diags = [...input.diags];
    if (sub === "inspect") {
        diags.push(...layoutRules(input.nodes, rects, vp));
        diags.push(...a11yRules(input.nodes, rects));
    }
    for (const n of input.nodes) {
        const r = rects[n.id];
        const row = {
            id: n.id, type: n.type,
            rect: r ? { x: r.x, y: r.y, w: r.w, h: r.h } : null,
        };
        if (n.est) row.est = true;
        if (sub === "inspect") {
            if (n.text !== undefined) row.text = n.text;
            if (n.interactive) row.interactive = true;
            if (n.label) row.label = n.label;
            if (!n.accessible) row.accessible = false;
            if (n.display) row.display = n.display;
        }
        console.log(JSON.stringify(row));
    }
    for (const d of diags) printDiag(d);
    if (!asJson && diags.length === 0) {
        console.error(`[sdui] ${input.nodes.length} nodos, ` +
            `viewport ${vp.w}×${vp.h} — sin diagnósticos`);
    }
    process.exit(diags.some((d) => d.severity === "error") ? 1 : 0);
}

if (sub === "trace") {
    // Ops del Display List que el host recibiría al montar — el
    // reconciler real emite; el sink solo graba (ADR-0182 §trace).
    const env = loadEnv();
    const m = mounted(env);
    const ops = [];
    createReconciler({
        ir: m.document, signals: m.signals,
        handlers: m.handlers,
        emit: (op) => ops.push(op),
    });
    if (asJson) {
        for (const op of ops) console.log(JSON.stringify(op));
    } else {
        const counts = {};
        for (const op of ops) {
            counts[op.op] = (counts[op.op] ?? 0) + 1;
        }
        console.log(JSON.stringify({
            ops: ops.length, byOp: counts,
            signals: Object.keys(m.signals).length,
            handlers: Object.keys(m.handlers ?? {}).length,
        }, null, 2));
    }
    process.exit(0);
}

if (sub === "parity") {
    // Mismo envelope bajo el perfil de cada plataforma: serveEnvelope
    // aplica los fallbacks declarados por plataforma (la sustitución es
    // la que vería ese cliente), luego monta+renderiza con el oráculo
    // nativo compartido y diffs rects/estructura por id de nodo. La
    // paridad real dispositivo↔web es cli/visual-parity.mjs — este
    // carril es la pre-verificación determinista del documento.
    const env = loadEnv();
    const vp = viewport();
    const tol = Number(flag("tol") ?? "0.5");
    const plats = (flag("platforms") ?? CAPABILITY_PLATFORMS.join(","))
        .split(",").map((s) => s.trim()).filter(Boolean);
    const perPlat = {};
    let failed = false;
    for (const p of plats) {
        if (!CAPABILITY_PLATFORMS.includes(p)) {
            die(`[sdui] plataforma desconocida: ${p}`);
        }
        let served;
        try {
            served = serveEnvelope(env,
                { platform: p, ir: IR_VERSION, sdui: SDUI_VERSION },
                { manifest });
        } catch (e) {
            for (const d of e.diagnostics ?? []) printDiag(d);
            console.error(`[sdui] ${p}: ${e.message}`);
            failed = true;
            continue;
        }
        const m = mounted(served.envelope ?? served, { platform: p });
        perPlat[p] = renderMounted(m, vp);
    }
    const names = Object.keys(perPlat);
    const base = names[0];
    const ids = {};
    for (const p of names) {
        for (const n of perPlat[p].input.nodes) ids[n.id] = true;
    }
    for (const id of Object.keys(ids)) {
        const present = names.filter((p) =>
            perPlat[p].input.nodes.some((n) => n.id === id));
        if (present.length !== names.length) {
            console.log(JSON.stringify({
                id, rule: "sdui.parity.structure", severity: "info",
                present, absent: names.filter((p) => !present.includes(p)),
            }));
            continue;
        }
        const r0 = perPlat[base].rects[id];
        for (const p of names.slice(1)) {
            const r = perPlat[p].rects[id];
            if (!r0 || !r) continue;
            const d = Math.max(Math.abs(r.x - r0.x), Math.abs(r.y - r0.y),
                Math.abs(r.w - r0.w), Math.abs(r.h - r0.h));
            if (d > tol) {
                failed = true;
                console.log(JSON.stringify({
                    id, rule: "sdui.parity.rect", severity: "error",
                    base: r0, [p]: r, drift: d,
                }));
            }
        }
    }
    if (!failed) {
        console.error(`[sdui] parity ${names.join("↔")}: ` +
            `${Object.keys(ids).length} nodos — sin divergencia >${tol}`);
    }
    process.exit(failed ? 1 : 0);
}

if (sub === "gateway") {
    // El gateway como proceso (P1): wrapper HTTP mínimo sobre la
    // función pura serveEnvelope — el perfil llega con la petición,
    // nunca se adivina (un perfil inventado serviría el doc a un
    // cliente que no lo monta). Política de firma como en `serve`:
    // --require-sig exige `sig` bien formado y --pubkey verifica
    // contra la clave esperada antes de servir.
    //
    //   POST /serve  {doc, profile, etag?} | {envelope, profile} →
    //     200 {mode:"live", envelope} | {mode:"static", document} +
    //          {diagnostics}
    //     304 (sin cuerpo)             — req.etag === envelope.etag:
    //                                    la copia del cliente sigue
    //                                    vigente (etag emite el doc,
    //                                    nunca se inventa en la petición)
    //     409 {diagnostics}            — rechazo de negociación
    //     400 {diagnostics}            — envelope ilegible/política
    //
    //   {doc} = id en el almacén `--dir <dir>` — el servidor POSEE el
    //   documento (un consumidor real nunca manda el envelope que quiere
    //   recibir; la forma inline {envelope,profile} queda para tooling).
    //   `<dir>/<doc>.envelope.json`; el id es [A-Za-z0-9_-]+ — sin
    //   traversal.
    const port = Number(flag("port") ?? "8471");
    const docsDir = flag("dir");
    const docIdRe = /^[A-Za-z0-9_-]+$/;
    const loadDoc = (doc) => {
        if (!docsDir || !docIdRe.test(doc)) return null;
        const p = join(resolve(docsDir), doc + ".envelope.json");
        return existsSync(p) ? JSON.parse(readFileSync(p, "utf-8")) : null;
    };
    const { createServer } = await import("node:http");
    const srv = createServer(async (req, res) => {
        const send = (code, obj) => {
            res.writeHead(code, { "content-type": "application/json" });
            res.end(JSON.stringify(obj));
        };
        if (req.method !== "POST" || req.url !== "/serve") {
            return send(404, {
                error: "POST /serve {doc|envelope, profile}"
            });
        }
        let body = "";
        req.on("data", (c) => { body += c; });
        req.on("end", async () => {
            let req0;
            try { req0 = JSON.parse(body); } catch {
                return send(400, {
                    diagnostics: [{
                        rule: "sdui.gateway.body", class: "schema",
                        severity: "error", message: "body no es JSON",
                    }]
                });
            }
            let env = req0?.envelope;
            const profile = req0?.profile;
            if (!env && typeof req0?.doc === "string") {
                try {
                    env = loadDoc(req0.doc);
                } catch {
                    env = null;
                }
                if (!env) {
                    return send(400, {
                        diagnostics: [{
                            rule: "sdui.gateway.doc", class: "schema",
                            severity: "error",
                            message: `doc "${req0.doc}" no resuelve ` +
                                "en el almacén (--dir) o id inválido",
                        }]
                    });
                }
            }
            // Validador condicional: el etag del cliente contra el del
            // documento cargado — igual → 304 sin cuerpo (la firma del
            // envelope cubre etag+ttl: un 304 de un tag firmado no puede
            // revivir una copia manipulada).
            if (env && typeof env.etag === "string" &&
                req0.etag === env.etag) {
                res.writeHead(304);
                return res.end();
            }
            if (!env || !profile?.platform) {
                return send(400, {
                    diagnostics: [{
                        rule: "sdui.gateway.profile", class: "schema",
                        severity: "error",
                        message: "faltan {doc|envelope} o " +
                            "profile.platform — el perfil viaja en la " +
                            "petición, no se adivina",
                    }]
                });
            }
            if (requireSig) {
                const v = await verifyEnvelopeSignature(
                    env, makeVerifier(pubkey));
                if (!v.ok) {
                    return send(400, { diagnostics: v.diagnostics });
                }
            }
            try {
                const r = serveEnvelope(env, profile,
                    { manifest, requireSig });
                send(200, {
                    ...(r.mode === "live"
                        ? { mode: "live", envelope: r.envelope }
                        : { mode: "static", document: r.document }),
                    diagnostics: r.diagnostics,
                });
            } catch (e) {
                send(409, {
                    diagnostics: e.diagnostics ?? [],
                    error: e.message
                });
            }
        });
    });
    srv.listen(port, () => {
        console.error(`[sdui] gateway :${port} — POST /serve ` +
            `${requireSig ? "(firma exigida)" : "(sin firma)"}` +
            (docsDir ? ` almacén=${resolve(docsDir)}` : " (sin --dir: solo {envelope} inline)"));
    });
}

if (sub === "mcp") {
    // Servidor MCP mínimo (JSON-RPC 2.0 sobre stdio, protocolo
    // 2024-11-05): expone las herramientas del bucle como tools.
    // stdout = protocolo; todo log va a stderr — nunca contaminar.
    const tools = [
        {
            name: "sdui_catalog",
            description: "Vocabulario SDUI del cliente: nodos, props " +
                "por plataforma, ops de expression-AST, intents, versiones",
            inputSchema: { type: "object", properties: {} },
        },
        {
            name: "sdui_validate",
            description: "Valida un envelope SDUI: esquema, intents " +
                "contra manifiesto, capacidades de plataforma, firma",
            inputSchema: {
                type: "object",
                properties: {
                    envelope: { type: "object" },
                    manifest: { type: "object" },
                    platform: { type: "string" },
                },
                required: ["envelope"],
            },
        },
        {
            name: "sdui_lower",
            description: "Baja el envelope del dialecto al IRDocument " +
                "vigente — la mitad compilador del bucle",
            inputSchema: {
                type: "object",
                properties: {
                    envelope: { type: "object" },
                    platform: { type: "string" },
                },
                required: ["envelope"],
            },
        },
        {
            name: "sdui_render",
            description: "Baja el envelope y lo layoutea con el Yoga " +
                "nativo — rects por nodo + diagnósticos (est=texto " +
                "estimado)",
            inputSchema: {
                type: "object",
                properties: {
                    envelope: { type: "object" },
                    viewport: { type: "string" },
                    platform: { type: "string" },
                },
                required: ["envelope"],
            },
        },
        {
            name: "sdui_inspect",
            description: "render + reglas layout/a11y por nodo " +
                "(overflow, solapes, táctil, legibilidad, labels)",
            inputSchema: {
                type: "object",
                properties: {
                    envelope: { type: "object" },
                    viewport: { type: "string" },
                    platform: { type: "string" },
                },
                required: ["envelope"],
            },
        },
    ];
    const reply = (id, result) =>
        console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
    const fail = (id, code, message) =>
        console.log(JSON.stringify(
            { jsonrpc: "2.0", id, error: { code, message } }));
    const callTool = async (name, a) => {
        const env = a?.envelope;
        if (name === "sdui_catalog") {
            return {
                ir: IR_VERSION, sdui: SDUI_VERSION, sem: SEMANTICS_VERSION,
                nodes: ELEMENT_CATALOG, props: PROPS_CAPABILITY,
            };
        }
        if (!env || typeof env !== "object") {
            throw new Error("envelope requerido");
        }
        const mft = a.manifest
            ? { manifest: a.manifest } : {};
        const plat = a.platform &&
            CAPABILITY_PLATFORMS.includes(a.platform)
            ? a.platform : undefined;
        if (name === "sdui_validate") {
            return validateEnvelope(env,
                { ...mft, platform: plat });
        }
        const rootFor = plat && env.doc?.root
            ? applyPlatformFallbacks(env.doc.root, plat)
            : env.doc?.root;
        if (name === "sdui_lower") {
            const lm = mountEnvelope(
                { ...env, doc: { ...env.doc, root: rootFor } },
                {}, { ...mft, platform: plat });
            return {
                document: lm.document,
                diagnostics: lm.diagnostics,
            };
        }
        const vp = (a.viewport ?? "390x844")
            .match(/^(\d+)x(\d+)$/);
        const vpd = vp
            ? { w: +vp[1], h: +vp[2] } : { w: 390, h: 844 };
        const m = mountEnvelope(
            { ...env, doc: { ...env.doc, root: rootFor } },
            {}, { ...mft, platform: plat });
        const input = irToOracleInput(m.document.root, m.signals, vpd);
        const rects = runOracle(input.lines);
        const nodes = input.nodes.map((n) => ({
            id: n.id, type: n.type, rect: rects[n.id] ?? null,
            ...(n.est ? { est: true } : {}),
            ...(n.text !== undefined ? { text: n.text } : {}),
        }));
        const diags = name === "sdui_inspect"
            ? [...input.diags, ...layoutRules(input.nodes, rects, vpd),
            ...a11yRules(input.nodes, rects)]
            : input.diags;
        return { nodes, diagnostics: diags };
    };
    const rl = createInterface({ input: process.stdin });
    rl.on("line", async (line) => {
        let msg;
        try { msg = JSON.parse(line); } catch { return; }
        const { id, method, params } = msg;
        if (method === "initialize") {
            reply(id, {
                protocolVersion: "2024-11-05",
                serverInfo: { name: "elur-sdui", version: String(SDUI_VERSION) },
                capabilities: { tools: {} },
            });
        } else if (method === "tools/list") {
            reply(id, { tools });
        } else if (method === "tools/call") {
            try {
                const result = await callTool(
                    params?.name, params?.arguments ?? {});
                reply(id, {
                    content: [{
                        type: "text",
                        text: JSON.stringify(result),
                    }],
                });
            } catch (e) {
                reply(id, {
                    content: [{
                        type: "text",
                        text: JSON.stringify({
                            error: e.message,
                            diagnostics: e.diagnostics ?? [],
                        }),
                    }],
                    isError: true,
                });
            }
        } else if (method === "ping") {
            reply(id, {});
        } else if (id !== undefined) {
            fail(id, -32601, `method desconocido: ${method}`);
        }
    });
    console.error("[sdui] mcp stdio listo — tools: " +
        tools.map((t) => t.name).join(", "));
    // El proceso vive del stdin — no process.exit.
}

if (sub !== "mcp" && sub !== "gateway") {
    die("uso: elur sdui catalog|validate|lower|serve|keygen|sign|" +
        "render|inspect|trace|parity|gateway|mcp <file> [--json]");
}
