#!/usr/bin/env node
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
        cryptoSign, timingSafeEqual, verify as cryptoVerify,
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
    EXPR_OPS, EXPR_SIGNATURES,
    A2UI_BASIC_CATALOG, A2UI_BASIC_CATALOG_V1, A2UI_CATALOG_SPEC,
    A2UI_COMPONENTS, A2UI_VERSIONS, A2UI_WIRE_VERSION,
    a2uiFrameHash, a2uiSigPayload, compileSduiSchema, diffEnvelopes,
    ejectA2uiToTs, ejectEnvelopeToTs, envelopeHash, epochResetSigPayload,
    isolateUntrustedActionData, promoteUiSourceToEnvelope,
    renderWireframeSvg, signRfc9421Request, simulateEnvelope,
    verifyA2uiSignature, verifyRfc9421Request, verifySignedAction,
    verifySignedEpochReset, verifySignedKeyset,
    createA2uiRenderer, diagnostic,
} from "../src/sdui/index.ts";
import { CAPABILITY_PLATFORMS } from "../src/ir/schema.ts";
import { createReconciler } from "../src/reconciler/reconciler.ts";
import { makeMcpImageBlock } from "../src/sdui/previewPng.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const sub = args[0];
const asJson = args.includes("--json");
const isStatic = args.includes("--static");

if (!sub || sub === "help" || sub === "--help" || sub === "-h" ||
    args.includes("--help") || args.includes("-h")) {
    console.log(
        "uso: elur sdui <subcomando> [opciones]\n\n" +
        "Subcomandos:\n" +
        "  catalog [--json]                     Vocabulario SDUI + A2UI\n" +
        "  schema --format json-schema|openai|anthropic|gemini|gbnf\n" +
        "         [--profile compact|full] [--version 1.0] [--catalog custom.json]\n" +
        "                                       Compila esquema para constrained decoding\n" +
        "  validate <file> [--require-sig ...]  Valida esquema, intents y firma\n" +
        "  lower <file> [--platform <p>]        Baja el envelope a IRDocument\n" +
        "  render <file> [--viewport WxH]       Rects por nodo con layout_oracle (Taffy)\n" +
        "  inspect <file> [--viewport WxH]      Render + reglas layout/a11y\n" +
        "  trace <file> [--json]                Ops del Display List al montar\n" +
        "  parity <file> [--platforms ...]      Compara rects entre perfiles\n" +
        "  serve <file> [--platform <p>]        Payload servido por perfil\n" +
        "  keygen [--out <prefijo>]             Genera par Ed25519 (.key/.pub)\n" +
        "  sign <file> --key <pem> [--kid id]   Firma un envelope con Ed25519\n" +
        "  reset-epoch --key <root.key> --aud <appId> [--epoch-seq N] [--out f]\n" +
        "                                       Emite un SignedEpochReset firmado\n" +
        "  tck-server --url <http://...> [--tier GW-T1|GW-T2|GW-T3] [--key k.key]\n" +
        "                                       Certifica cualquier servidor SDUI/A2UI\n" +
        "  eject <file.json> [--out path.ts] [--name Screen]\n" +
        "                                       Congela SDUI/A2UI a código TS ui`...`\n" +
        "  promote <file.ts> [--out screen.json] [--doc-id home] [--aud app]\n" +
        "                                       Promueve ui`...` declarativo a envelope SDUI v2\n" +
        "  gateway [--dir docs] [--host 127.0.0.1] [--port 8471]\n" +
        "          [--pubkey k.pub --require-sig] [--aud appId]\n" +
        "          [--auth-token tok | --publish-pubkey kid=x] [--cors-origin o]\n" +
        "          [--data-plane-only] [--require-action-pop] [--dev-autosign]\n" +
        "  mcp [--key k.key --kid app --aud appId] [--auth-token tok]\n" +
        "      [--gateway http://127.0.0.1:8471]",
    );
    process.exit(0);
}

const die = (msg) => { console.error(msg); process.exit(2); };

const flag = (name) => {
    const i = args.indexOf("--" + name);
    return i >= 0 ? args[i + 1] : undefined;
};
const VALUE_FLAGS = new Set(["manifest", "platform", "profile",
    "viewport", "platforms", "tol", "out", "key", "pubkey", "dir",
    "port", "host", "gateway", "kid", "max-body", "auth-token",
    "publish-pubkey", "cors-origin", "aud", "keyset", "scope",
    "epoch-seq", "new-seq-floor", "root-pubkey", "url", "tier",
    "format", "version", "catalog", "name", "doc-id"]);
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

if (sub === "schema") {
    const format = flag("format") ?? "json-schema";
    const profile = flag("profile") === "full" ? "full" : "compact";
    const version = flag("version") === "0.9" ? "0.9" : "1.0";
    const customFile = flag("catalog");
    const customCatalogs = customFile && existsSync(resolve(customFile))
        ? [JSON.parse(readFileSync(resolve(customFile), "utf8"))]
        : undefined;
    const out = compileSduiSchema({ format, profile, version, customCatalogs });
    console.log(typeof out === "string" ? out : JSON.stringify(out, null, 2));
    process.exit(0);
}

if (sub === "tck-server") {
    const { runServerTck } = await import("./tck-server.mjs");
    const url = flag("url");
    if (!url) {
        die("[sdui] tck-server exige --url http://...");
    }
    const report = await runServerTck({
        url,
        tier: flag("tier") ?? "GW-T2",
        keyFile: flag("key"),
        kid: flag("kid") ?? "app",
        authToken: flag("auth-token"),
        aud: flag("aud") ?? "com.elur.tck",
    });
    const outFile = flag("out");
    if (outFile) writeFileSync(resolve(outFile), JSON.stringify(report, null, 2) + "\n");
    if (asJson) {
        console.log(JSON.stringify(report, null, 2));
    } else {
        for (const c of report.checks) {
            console.log(`[tck-server] ${c.ok ? "PASS" : "FAIL"} ${c.id} (${c.tier}, ${c.ms}ms)${c.error ? " — " + c.error : ""}`);
        }
        console.log(`[tck-server] ${report.tier}: ${report.passed}/${report.checks.length} passed`);
    }
    process.exit(report.ok ? 0 : 1);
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

if (sub === "reset-epoch") {
    const keyFile = flag("key");
    const aud = flag("aud");
    if (!keyFile || !existsSync(resolve(keyFile))) {
        die("[sdui] reset-epoch exige --key <root.key>");
    }
    if (!aud) {
        die("[sdui] reset-epoch exige --aud <applicationId>");
    }
    const priv = createPrivateKey(readFileSync(resolve(keyFile), "utf-8"));
    const pubX = createPublicKey(priv).export({ format: "jwk" }).x;
    const kid = flag("kid") ?? "root";
    const epochSeq = Number(flag("epoch-seq") ?? "1");
    const newSeqFloor = Number(flag("new-seq-floor") ?? "0");
    const scope = flag("scope") ?? "*";
    const base = {
        type: "epoch-reset",
        version: 1,
        aud,
        scope,
        epochSeq,
        newSeqFloor,
        issuedAt: Date.now(),
    };
    const sig = cryptoSign(null, Buffer.from(epochResetSigPayload(base), "utf8"), priv)
        .toString("base64url");
    const outObj = { ...base, sig: { alg: "ed25519", kid, key: pubX, sig } };
    const outFile = flag("out");
    const json = JSON.stringify(outObj, null, 2) + "\n";
    if (outFile) {
        writeFileSync(resolve(outFile), json);
        console.log(`reset-epoch → ${outFile} (epochSeq=${epochSeq}, scope=${scope})`);
    } else {
        process.stdout.write(json);
    }
    process.exit(0);
}

function makePemSigner(privPem, kid = "app") {
    const priv = createPrivateKey(privPem);
    const pub = createPublicKey(priv).export({ format: "jwk" }).x;
    return {
        alg: "ed25519",
        kid: () => kid,
        publicKey: () => pub,
        sign: async (payload) => ({
            alg: "ed25519",
            kid,
            key: pub,
            sig: cryptoSign(null, Buffer.from(payload, "utf8"), priv).toString("base64url"),
        }),
    };
}

function signEnvelopeWithPem(env, privPem, kid) {
    const priv = createPrivateKey(privPem);
    const pub = createPublicKey(priv).export({ format: "jwk" }).x;
    const clone = { ...env };
    delete clone.sig;
    const payload = sigPayload(clone);
    const sig = cryptoSign(null, Buffer.from(payload, "utf8"), priv)
        .toString("base64url");
    clone.sig = { alg: "ed25519", key: pub, sig, ...(kid ? { kid } : {}) };
    return clone;
}

function signA2uiWithPem(frame, privPem, kid) {
    const priv = createPrivateKey(privPem);
    const pub = createPublicKey(priv).export({ format: "jwk" }).x;
    const clone = { ...frame, a2ui: frame.a2ui ?? A2UI_WIRE_VERSION };
    delete clone.sig;
    const payload = a2uiSigPayload(clone);
    const sig = cryptoSign(null, Buffer.from(payload, "utf8"), priv)
        .toString("base64url");
    clone.sig = { alg: "ed25519", key: pub, sig, ...(kid ? { kid } : {}) };
    return clone;
}

function buildCatalog(filter = {}) {
    const specVer = filter?.version === "1.0" || filter?.version === "v1.0"
        ? "1.0"
        : filter?.version === "0.9" || filter?.version === "v0.9"
            ? "0.9"
            : null;
    const a2uiBlock = {
        catalogId: A2UI_BASIC_CATALOG,
        catalogIdV1: A2UI_BASIC_CATALOG_V1,
        versions: [...A2UI_VERSIONS],
        components: [...A2UI_COMPONENTS],
        fallbackOnly: ["Video", "AudioPlayer"],
        ...A2UI_CATALOG_SPEC,
        ...(specVer ? {
            dynamicValues: { [specVer]: A2UI_CATALOG_SPEC.dynamicValues[specVer] },
            mixins: {
                common: A2UI_CATALOG_SPEC.mixins.common,
                [specVer]: A2UI_CATALOG_SPEC.mixins[specVer],
            },
        } : {}),
    };
    if (typeof filter?.component === "string" && filter.component) {
        const comp = filter.component;
        return {
            ir: IR_VERSION,
            sdui: SDUI_VERSION,
            component: comp,
            schema: A2UI_CATALOG_SPEC.componentSchemas[comp] ?? null,
            actions: A2UI_CATALOG_SPEC.actions,
            dynamicValues: a2uiBlock.dynamicValues,
            mixins: a2uiBlock.mixins,
            ...(comp === "Icon" ? { icons: A2UI_CATALOG_SPEC.icons } : {}),
        };
    }
    if (typeof filter?.node === "string" && filter.node) {
        const nd = filter.node;
        return {
            ir: IR_VERSION,
            sdui: SDUI_VERSION,
            node: nd,
            capability: ELEMENT_CATALOG[nd] ?? null,
            props: PROPS_CAPABILITY,
        };
    }
    const full = {
        ir: IR_VERSION,
        sdui: SDUI_VERSION,
        sem: SEMANTICS_VERSION,
        nodes: ELEMENT_CATALOG,
        props: PROPS_CAPABILITY,
        exprOps: [...EXPR_OPS],
        exprSignatures: EXPR_SIGNATURES,
        intents: ["module", "set", "emit", "nav", "send"],
        wrappers: ["when", "switch"],
        sections: ["worklets", "machines", "transitions"],
        responsive: {
            summary: "el shell de la app alimenta el viewport en vivo — el autor no publica nada",
            sdui: "declara vw/vh en envelope.signals y el shell las mantiene actualizadas (enteros px) en cada resize; combina con when/switch en el root: {\"when\":{\"gte\":[{\"ref\":\"vw\"},840]},\"then\":<expanded>,\"else\":<compact>} — la rama activa propaga flex al wrapper",
            a2ui: "el shell escribe /vw y /vh en el dataModel de cada superficie en resize — referenciables con {\"@path\":\"/vw\"} o dentro de formatString",
            notes: [
                "valores enteros en px (dp lógicos en android)",
                "re-evaluación en vivo al redimensionar la ventana — sin reload ni republish",
                "lineHeight unitless es multiplicador CSS (no px): usa 1.4-1.6, no valores de píxel",
                "detalle completo en docs/RESPONSIVE.md del proyecto",
            ],
        },
        a2ui: a2uiBlock,
    };
    if (typeof filter?.section === "string" && filter.section) {
        const sec = filter.section;
        if (sec === "expr") {
            return { ir: IR_VERSION, sdui: SDUI_VERSION, exprOps: full.exprOps, exprSignatures: full.exprSignatures };
        }
        if (sec in full) {
            return { ir: IR_VERSION, sdui: SDUI_VERSION, [sec]: full[sec] };
        }
    }
    return full;
}

if (sub === "sign") {
    if (!file) die("uso: sdui sign <envelope.json> --key <pfx.key|pem>");
    const keyFile = flag("key");
    if (!keyFile) die("uso: sdui sign <envelope.json> --key <pfx.key>");
    const env = JSON.parse(readFileSync(resolve(file), "utf-8"));
    const privPem = readFileSync(resolve(keyFile), "utf-8");
    const signed = signEnvelopeWithPem(env, privPem, flag("kid"));
    console.log(JSON.stringify(signed, null, asJson ? 0 : 2));
    process.exit(0);
}

if (sub === "eject") {
    if (!file) die("uso: sdui eject <envelope-or-a2ui.json> [--out path.ts] [--name Screen]");
    const raw = JSON.parse(readFileSync(resolve(file), "utf-8"));
    let code;
    if (Array.isArray(raw)) {
        const res = ejectA2uiToTs(raw, { componentName: flag("name") });
        if (!res.ok || !res.code) {
            console.error(JSON.stringify(res.diagnostics, null, 2));
            process.exit(1);
        }
        code = res.code;
    } else {
        code = ejectEnvelopeToTs(raw, { componentName: flag("name") });
    }
    const outPath = flag("out");
    if (outPath) {
        writeFileSync(resolve(outPath), code);
        console.log(`[sdui] ejected → ${resolve(outPath)}`);
    } else {
        process.stdout.write(code);
    }
    process.exit(0);
}

if (sub === "promote") {
    if (!file) die("uso: sdui promote <screen.ts> [--out screen.envelope.json] [--doc-id home] [--aud com.app]");
    const src = readFileSync(resolve(file), "utf-8");
    const res = promoteUiSourceToEnvelope(src, {
        docId: flag("doc-id"),
        aud: flag("aud"),
    });
    if (!res.ok || !res.envelope) {
        console.error(JSON.stringify(res.diagnostics, null, 2));
        process.exit(1);
    }
    const serialized = JSON.stringify(res.envelope, null, asJson ? 0 : 2) + "\n";
    const outPath = flag("out");
    if (outPath) {
        writeFileSync(resolve(outPath), serialized);
        console.log(`[sdui] promoted → ${resolve(outPath)}`);
    } else {
        process.stdout.write(serialized);
    }
    process.exit(0);
}

if (sub === "catalog") {
    console.log(JSON.stringify(buildCatalog(), null, asJson ? 0 : 2));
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
const ORACLE_EXE = process.platform === "win32" ? ".exe" : "";
let oracleBuildAttempted = false;

// Orden de búsqueda: ELUR_ORACLE_BIN → prebuilt empaquetado
// (native/layout-oracle/prebuilt/<plat>-<arch> — CI lo compila por SO y
// viaja en el tarball) → @elurjs/oracle-<plat>-<arch> (ADR-0223,
// opcional) → salidas cmake locales (single-config y multi-config
// MSVC/Xcode: build/<Config>/yoga_oracle[.exe]).
function oracleBin() {
    const candidates = [];
    if (process.env.ELUR_ORACLE_BIN) {
        candidates.push(process.env.ELUR_ORACLE_BIN);
    }
    const npmPlat =
        `${process.platform === "win32" ? "windows" : process.platform}-${process.arch}`;
    // Prioridad 1: layout_oracle (Taffy — Flexbox + CSS Grid + Block, ADR-0239)
    candidates.push(resolve(ORACLE_DIR, `../layout-taffy/target/release/layout_oracle${ORACLE_EXE}`));
    candidates.push(join(ORACLE_DIR, `prebuilt/${npmPlat}/layout_oracle${ORACLE_EXE}`));
    candidates.push(resolve(__dirname, `../../oracle-${npmPlat}/bin/layout_oracle${ORACLE_EXE}`));
    // Compatibilidad retro: yoga_oracle
    candidates.push(join(ORACLE_DIR, `prebuilt/${npmPlat}/yoga_oracle${ORACLE_EXE}`));
    candidates.push(resolve(__dirname, `../../oracle-${npmPlat}/bin/yoga_oracle${ORACLE_EXE}`));
    for (const cfg of ["", "Debug", "Release", "RelWithDebInfo", "MinSizeRel"]) {
        candidates.push(join(ORACLE_DIR,
            cfg ? `build/${cfg}/yoga_oracle${ORACLE_EXE}` : `build/yoga_oracle${ORACLE_EXE}`));
    }
    for (const c of candidates) {
        if (c && existsSync(c)) return c;
    }
    return null;
}

let wasmOracleSync = undefined;
function getSyncWasmOracle() {
    if (wasmOracleSync !== undefined) return wasmOracleSync;
    const wasmCandidates = [
        join(ORACLE_DIR, "prebuilt/wasm/layout_oracle.wasm"),
        resolve(ORACLE_DIR, "../layout-taffy/target/wasm32-unknown-unknown/release/elur_layout_taffy.wasm"),
        join(ORACLE_DIR, "prebuilt/wasm/yoga_oracle.wasm"),
    ];
    const wasmPath = wasmCandidates.find((p) => existsSync(p));
    if (!wasmPath) {
        wasmOracleSync = null;
        return null;
    }
    try {
        const bytes = readFileSync(wasmPath);
        const mod = new WebAssembly.Module(bytes);
        const imports = {
            wasi_snapshot_preview1: {
                proc_exit: (c) => { throw new Error(`layout_oracle.wasm exit(${c})`); },
                fd_write: () => 0,
                fd_close: () => 0,
                fd_seek: () => 0,
                environ_sizes_get: () => 0,
                environ_get: () => 0,
                clock_time_get: () => 0,
            },
        };
        const inst = new WebAssembly.Instance(mod, imports);
        const ex = inst.exports;
        if (typeof ex._initialize === "function") ex._initialize();
        const enc = new TextEncoder();
        const dec = new TextDecoder();
        wasmOracleSync = (program) => {
            const input = enc.encode(program);
            const inPtr = ex.elur_oracle_alloc(input.length || 1);
            if (!inPtr) throw new Error("layout_oracle.wasm alloc input failed");
            new Uint8Array(ex.memory.buffer, inPtr, input.length).set(input);
            let cap = Math.max(8192, input.length * 4);
            let outPtr = ex.elur_oracle_alloc(cap);
            try {
                let n = ex.elur_oracle_eval(inPtr, input.length, outPtr, cap);
                if (n < 0) throw new Error(`layout_oracle.wasm eval error=${n}`);
                if (n > cap) {
                    ex.elur_oracle_free(outPtr, cap);
                    cap = n + 64;
                    outPtr = ex.elur_oracle_alloc(cap);
                    n = ex.elur_oracle_eval(inPtr, input.length, outPtr, cap);
                    if (n < 0) throw new Error(`layout_oracle.wasm eval error=${n}`);
                }
                return dec.decode(new Uint8Array(ex.memory.buffer, outPtr, n));
            } finally {
                ex.elur_oracle_free(inPtr, input.length || 1);
                if (outPtr) ex.elur_oracle_free(outPtr, cap);
            }
        };
        return wasmOracleSync;
    } catch {
        wasmOracleSync = null;
        return null;
    }
}

function tryEnsureOracle() {
    const found = oracleBin();
    if (found) return found;
    if (oracleBuildAttempted) return null;
    oracleBuildAttempted = true;
    const taffyDir = resolve(ORACLE_DIR, "../layout-taffy");
    if (existsSync(join(taffyDir, "Cargo.toml"))) {
        const cargoCheck = spawnSync("cargo", ["--version"], { encoding: "utf8" });
        if (!cargoCheck.error && cargoCheck.status === 0) {
            try {
                console.error("[sdui] compilando layout_oracle (Taffy, host-side)…");
                execFileSync("cargo", ["build", "--release", "--bin", "layout_oracle"],
                    { cwd: taffyDir, stdio: ["ignore", 2, 2] });
                return oracleBin();
            } catch { /* fallback a WASM */ }
        }
    }
    return null;
}

function tryRunOracle(lines) {
    const prog = lines.join("\n") + "\n";
    const bin = tryEnsureOracle();
    if (bin) {
        const r = spawnSync(bin, [], { input: prog, encoding: "utf8" });
        if (!r.error && r.status === 0) {
            return { available: true, rects: parseOracleRects(r.stdout) };
        }
    }
    const wasmEval = getSyncWasmOracle();
    if (wasmEval) {
        try {
            return { available: true, rects: parseOracleRects(wasmEval(prog)) };
        } catch (e) {
            return { available: false, rects: {}, error: e?.message ?? String(e) };
        }
    }
    return { available: false, rects: {}, error: "layout_oracle CLI y layout_oracle.wasm no disponibles" };
}

function runOracle(lines) {
    const res = tryRunOracle(lines);
    if (!res.available) {
        die(`[sdui] layout_oracle no disponible (${res.error ?? "binario/wasm ausente"})`);
    }
    return res.rects;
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

function inspectEnvelopeWithOracle(env, opts = {}) {
    const plat = opts.platform && CAPABILITY_PLATFORMS.includes(opts.platform)
        ? opts.platform : undefined;
    const mft = opts.manifest ? { manifest: opts.manifest } : {};
    const vpMatch = String(opts.viewport ?? "390x844").match(/^(\d+)x(\d+)$/);
    const vpd = vpMatch ? { w: +vpMatch[1], h: +vpMatch[2] } : { w: 390, h: 844 };
    const rootFor = plat && env.doc?.root
        ? applyPlatformFallbacks(env.doc.root, plat)
        : env.doc?.root;
    const m = mountEnvelope(
        { ...env, doc: { ...env.doc, root: rootFor } },
        {}, { ...mft, platform: plat });
    const input = irToOracleInput(m.document.root, m.signals, vpd);
    const oracle = tryRunOracle(input.lines);
    const nodes = input.nodes.map((n) => ({
        id: n.id, type: n.type,
        rect: oracle.available ? (oracle.rects[n.id] ?? null) : null,
        ...(n.est ? { est: true } : {}),
        ...(n.text !== undefined ? { text: n.text } : {}),
        ...(n.interactive ? { interactive: true } : {}),
        ...(n.label ? { label: n.label } : {}),
    }));
    const diags = [...m.diagnostics, ...input.diags];
    if (opts.runRules !== false) {
        if (oracle.available) {
            diags.push(...layoutRules(input.nodes, oracle.rects, vpd));
            diags.push(...a11yRules(input.nodes, oracle.rects));
        } else {
            diags.push(diagnostic(
                "sdui.oracle.cmake_missing", "capability", "warn",
                "cmake/compilador C++ ausente: validados esquema, expresiones, intents y semántica; geometría Yoga omitida",
            ));
            diags.push(...a11yRules(input.nodes, {}));
        }
    }
    return {
        ok: diags.every((d) => d.severity !== "error"),
        oracleAvailable: oracle.available,
        nodes,
        diagnostics: diags,
    };
}

const DEFAULT_A2UI_MANIFEST = {
    actions: {
        "a2ui.action": {},
        "a2ui.function": {},
        "a2ui.module": {},
    },
};

const A2UI_REJECT_RULES = new Set([
    "sdui.a2ui.shape",
    "sdui.a2ui.surface",
    "sdui.a2ui.data",
    "sdui.a2ui.message",
]);

function promoteA2uiRejects(diags) {
    return diags.map((d) =>
        A2UI_REJECT_RULES.has(d.rule) && d.severity !== "error"
            ? { ...d, severity: "error" }
            : d);
}

function inferA2uiSurfaceId(messages, explicit) {
    if (typeof explicit === "string" && explicit.length > 0) return explicit;
    if (Array.isArray(messages)) {
        for (const m of messages) {
            const sid = m?.createSurface?.surfaceId ??
                m?.updateComponents?.surfaceId ??
                m?.updateDataModel?.surfaceId ??
                m?.deleteSurface?.surfaceId;
            if (typeof sid === "string" && sid.length > 0) return sid;
        }
    }
    return null;
}

function inspectA2uiMessages(messages, opts = {}) {
    if (!Array.isArray(messages) || messages.length === 0) {
        throw new Error("messages debe ser un array no vacío de mensajes A2UI");
    }
    const r = createA2uiRenderer();
    for (const bm of opts.baselineMessages ?? []) {
        r.apply(bm);
    }
    const applyDiags = promoteA2uiRejects(
        messages.flatMap((m) => r.apply(m)),
    );
    const targetSurface = inferA2uiSurfaceId(messages, opts.surfaceId) ??
        r.surfaces()[0] ?? "default";
    const env = r.envelope(targetSurface);
    const transDiags = r.envelopeDiagnostics(targetSurface);
    if (!env) {
        const all = [...applyDiags, ...transDiags];
        return {
            ok: false,
            surfaceId: targetSurface,
            envelope: null,
            nodes: [],
            diagnostics: all.length
                ? all
                : [diagnostic(
                    "sdui.a2ui.root", "schema", "error",
                    `la superficie "${targetSurface}" no produjo un root montable`,
                )],
        };
    }
    const inspected = inspectEnvelopeWithOracle(env, {
        ...opts,
        manifest: opts.manifest ?? DEFAULT_A2UI_MANIFEST,
    });
    const diagnostics = [...applyDiags, ...transDiags, ...inspected.diagnostics];
    return {
        ok: diagnostics.every((d) => d.severity !== "error"),
        surfaceId: targetSurface,
        oracleAvailable: inspected.oracleAvailable,
        envelope: env,
        nodes: inspected.nodes,
        diagnostics,
    };
}

if (sub === "gateway") {
    // El gateway como proceso HTTP (ADR-0182/0184 + live push multi-target):
    //   OPTIONS *        → 204 CORS preflight
    //   POST /serve      → negocia {doc|envelope, profile, etag?}
    //   POST /publish    → publica {kind:"sdui", doc?, envelope} | {kind:"a2ui", surfaceId?, messages, append?}
    //   GET  /poll?since → delta JSON instantáneo (compatible con timeout 10s de hosts nativos)
    //   GET  /stream     → SSE text/event-stream para Web
    //   POST /action     → registra acciones de vuelta desde la app (a2ui.action / intents)
    //   GET  /actions    → devuelve cola reciente de acciones para inspección del agente
    const port = Number(flag("port") ?? "8471");
    const host = flag("host") ?? "127.0.0.1";
    const isLoopback = host === "127.0.0.1" || host === "::1" || host === "localhost";
    const isProd = process.env.NODE_ENV === "production" ||
        process.env.ELUR_ENV === "prod" ||
        process.env.ELUR_ENV === "production";
    const dataPlaneOnly = args.includes("--data-plane-only");
    const devAutosign = args.includes("--dev-autosign");
    const requireActionPop = args.includes("--require-action-pop");
    const expectedAud = flag("aud");
    const authToken = flag("auth-token") ?? process.env.ELUR_PUBLISH_TOKEN ?? null;
    const publishPubArg = flag("publish-pubkey");
    const publishPubKeys = {};
    if (publishPubArg) {
        for (const entry of publishPubArg.split(",")) {
            const eq = entry.indexOf("=");
            if (eq > 0) {
                const k = entry.slice(0, eq).trim();
                const raw = entry.slice(eq + 1).trim();
                publishPubKeys[k] = existsSync(resolve(raw))
                    ? readFileSync(resolve(raw), "utf-8").trim()
                    : raw;
            } else if (entry.trim()) {
                const raw = entry.trim();
                publishPubKeys["app"] = existsSync(resolve(raw))
                    ? readFileSync(resolve(raw), "utf-8").trim()
                    : raw;
            }
        }
    }
    const rootPubArg = flag("root-pubkey");
    const rootPubkey = rootPubArg
        ? (existsSync(resolve(rootPubArg))
            ? readFileSync(resolve(rootPubArg), "utf-8").trim()
            : rootPubArg)
        : pubkey;
    const corsOriginArg = flag("cors-origin");
    const allowedOrigins = corsOriginArg
        ? corsOriginArg.split(",").map((s) => s.trim()).filter(Boolean)
        : null;
    const keysetFile = flag("keyset");
    let currentKeyset = keysetFile && existsSync(resolve(keysetFile))
        ? JSON.parse(readFileSync(resolve(keysetFile), "utf-8"))
        : null;
    if (devAutosign && (!isLoopback || isProd)) {
        die("[sdui] --dev-autosign está prohibido fuera de loopback o en producción (ADR-0228)");
    }
    if (!dataPlaneOnly && (!isLoopback || isProd) &&
        !authToken && Object.keys(publishPubKeys).length === 0) {
        die("[sdui] Control Plane expuesto (no-loopback o producción) exige " +
            "--auth-token, --publish-pubkey o --data-plane-only (ADR-0228)");
    }
    if (devAutosign) {
        console.error("[sdui] WARN: --dev-autosign activo (solo desarrollo local en loopback)");
    }
    // ADR-0226: puerto estricto por defecto — clientes y MCP fijan :8471;
    // avanzar en silencio los dejaba hablando con otro proceso.
    const allowPortFallback = args.includes("--port-fallback");
    const epoch = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const docsDir = flag("dir");
    const keyFile = flag("key");
    const defaultKid = flag("kid") ?? "app";
    const gatewayPrivPem = devAutosign && keyFile && existsSync(resolve(keyFile))
        ? readFileSync(resolve(keyFile), "utf-8")
        : null;
    if (keyFile && !devAutosign) {
        console.error("[sdui] nota: --key ignorado en gateway sin --dev-autosign " +
            "(ADR-0228: el Data Plane no auto-firma; el emisor firma antes de /publish)");
    }
    const docIdRe = /^[A-Za-z0-9_-]+$/;
    const actionKindRe = /^[A-Za-z0-9_.:-]{1,64}$/;
    const docsMem = new Map();
    const a2uiRenderer = createA2uiRenderer();
    const a2uiHistory = new Map();
    const a2uiFrames = new Map();
    const a2uiLastHash = new Map();
    const knownFrameHashes = new Set();
    const sessionKeys = new Map();
    const sessionActionSeq = new Map();
    const seenActionNonces = new Set();
    let lastSignedEpochReset = null;
    const actionsLog = [];
    const sseClients = new Set();
    let rev = 0;
    let seqFloor = 1;
    let liveItem = null;

    // Estado persistente del gateway: reiniciarlo no debe "volver" al seed
    // de disco ni resetear rev (los clientes ignorarían revs menores).
    const stateFile = docsDir
        ? join(resolve(docsDir), ".sdui-state.json") : null;
    const saveState = () => {
        if (!stateFile) return;
        try {
            writeFileSync(stateFile, JSON.stringify({
                rev, seqFloor, liveItem,
                docs: Object.fromEntries(docsMem),
                a2uiHistory: Object.fromEntries(a2uiHistory),
                a2uiFrames: Object.fromEntries(a2uiFrames),
                actions: actionsLog,
            }));
        } catch { /* docs/ no escribible — el estado queda solo en memoria */ }
    };

    const loadDiskDoc = (doc) => {
        if (!docsDir || !docIdRe.test(doc)) return null;
        const p = join(resolve(docsDir), doc + ".envelope.json");
        return existsSync(p) ? JSON.parse(readFileSync(p, "utf-8")) : null;
    };
    const loadDoc = (doc) => {
        if (docsMem.has(doc)) return docsMem.get(doc);
        return loadDiskDoc(doc);
    };

    const seedHome = loadDiskDoc("home");
    if (seedHome) {
        docsMem.set("home", seedHome);
        if (typeof seedHome.seq === "number" && seedHome.seq >= seqFloor) {
            seqFloor = seedHome.seq + 1;
        }
        rev = 1;
        liveItem = {
            rev,
            kind: "sdui",
            doc: "home",
            envelope: seedHome,
            updatedAt: Date.now(),
        };
    }

    if (stateFile && existsSync(stateFile)) {
        try {
            const st = JSON.parse(readFileSync(stateFile, "utf-8"));
            if (typeof st.rev === "number" && st.rev > rev) rev = st.rev;
            if (typeof st.seqFloor === "number" && st.seqFloor > seqFloor) {
                seqFloor = st.seqFloor;
            }
            if (st.docs && typeof st.docs === "object") {
                for (const [d, e] of Object.entries(st.docs)) {
                    if (docIdRe.test(d)) docsMem.set(d, e);
                }
            }
            for (const [sid, msgs] of Object.entries(st.a2uiHistory ?? {})) {
                if (Array.isArray(msgs)) {
                    a2uiHistory.set(sid, msgs);
                    for (const m of msgs) a2uiRenderer.apply(m);
                }
            }
            for (const [sid, flist] of Object.entries(st.a2uiFrames ?? {})) {
                if (Array.isArray(flist)) a2uiFrames.set(sid, flist);
            }
            if (Array.isArray(st.actions)) actionsLog.push(...st.actions.slice(-50));
            if (st.liveItem && typeof st.liveItem === "object") {
                liveItem = st.liveItem;
            }
            console.error(`[sdui] estado restaurado (rev=${rev}) ← ${stateFile}`);
        } catch { /* estado corrupto — arranque limpio */ }
    }

    const corsHeadersFor = (req) => {
        const origin = req?.headers?.origin;
        const base = {
            "access-control-allow-methods": "GET, POST, OPTIONS",
            "access-control-allow-headers":
                "content-type, if-none-match, authorization, signature, signature-input, content-digest",
        };
        if (allowedOrigins) {
            if (typeof origin === "string" && allowedOrigins.includes(origin)) {
                return { ...base, "access-control-allow-origin": origin, vary: "Origin" };
            }
            return base;
        }
        if (isLoopback && !isProd) {
            return { ...base, "access-control-allow-origin": "*" };
        }
        return base;
    };

    const hasControlPlaneAuth = Boolean(authToken) || Object.keys(publishPubKeys).length > 0;
    const verifyControlPlaneAuth = async (req, rawBody, pathname) => {
        if (!hasControlPlaneAuth) return { ok: true };
        const authHdr = req.headers?.authorization ?? "";
        if (authToken && typeof authHdr === "string" && authHdr.startsWith("Bearer ")) {
            const got = Buffer.from(authHdr.slice(7).trim(), "utf8");
            const want = Buffer.from(authToken, "utf8");
            if (got.length === want.length && timingSafeEqual(got, want)) {
                return { ok: true };
            }
        }
        if (Object.keys(publishPubKeys).length > 0 &&
            req.headers?.["signature-input"] && req.headers?.signature) {
            const r = await verifyRfc9421Request(
                {
                    method: req.method ?? "POST",
                    path: pathname,
                    authority: req.headers?.host,
                    body: rawBody,
                    headers: req.headers ?? {},
                },
                makeVerifier(null),
                publishPubKeys,
            );
            if (r.ok) return { ok: true, keyid: r.keyid };
            return { ok: false, error: r.error ?? "RFC 9421 inválido" };
        }
        return { ok: false, error: "autenticación Control Plane requerida (Bearer o RFC 9421)" };
    };

    const broadcastLive = (payload) => {
        const frame = `data: ${JSON.stringify(payload)}\n\n`;
        for (const client of sseClients) {
            try { client.write(frame); } catch { sseClients.delete(client); }
        }
    };

    const maxBodyBytes = Math.max(4096, Number(flag("max-body") ?? String(1024 * 1024)));
    const maxActionBytes = 64 * 1024;
    const readRawBody = (req, limit = maxBodyBytes) => new Promise((resolveBody, rejectBody) => {
        let body = "";
        let byteLen = 0;
        let tooLarge = false;
        req.on("data", (c) => {
            byteLen += typeof c === "string" ? Buffer.byteLength(c) : c.length;
            if (byteLen > limit) {
                if (!tooLarge) {
                    tooLarge = true;
                    const err = new Error(`body supera el límite de ${limit} bytes`);
                    err.code = "BODY_TOO_LARGE";
                    rejectBody(err);
                }
                if (byteLen > limit * 16) req.destroy();
                return;
            }
            body += c;
        });
        req.on("end", () => {
            if (tooLarge) return;
            resolveBody(body);
        });
        req.on("error", rejectBody);
    });
    const readJsonBody = async (req, limit = maxBodyBytes) => {
        const raw = await readRawBody(req, limit);
        return raw ? JSON.parse(raw) : {};
    };

    const { createServer } = await import("node:http");
    const srv = createServer(async (req, res) => {
        const corsHeaders = corsHeadersFor(req);
        const send = (code, obj) => {
            res.writeHead(code, {
                ...corsHeaders,
                "content-type": "application/json; charset=utf-8",
            });
            res.end(JSON.stringify(obj));
        };
        if (req.method === "OPTIONS") {
            res.writeHead(204, corsHeaders);
            return res.end();
        }
        const urlObj = new URL(req.url ?? "/", "http://127.0.0.1");
        const pathname = urlObj.pathname;

        if (req.method === "GET" && pathname === "/keyset.json") {
            if (!currentKeyset) {
                return send(404, { ok: false, error: "keyset no configurado" });
            }
            return send(200, currentKeyset);
        }

        if (req.method === "POST" && pathname === "/session") {
            let body;
            try { body = await readJsonBody(req, 16 * 1024); } catch {
                return send(400, { ok: false, error: "body no es JSON" });
            }
            if (!body || typeof body.sessionId !== "string" || body.sessionId.length < 4 ||
                typeof body.devicePubKey !== "string" || body.devicePubKey.length < 32) {
                return send(400, {
                    ok: false,
                    diagnostics: [{
                        rule: "sdui.session.shape", class: "schema", severity: "error",
                        message: "POST /session exige {sessionId, devicePubKey}",
                    }],
                });
            }
            sessionKeys.set(body.sessionId, body.devicePubKey);
            return send(200, { ok: true, sessionId: body.sessionId });
        }

        if (req.method === "GET" &&
            (pathname === "/" || pathname === "/favicon.ico")) {
            return send(200, {
                ok: true, rev, seqFloor, epoch,
                dataPlaneOnly,
                aud: expectedAud ?? null,
                dir: docsDir ? resolve(docsDir) : null,
                rutas: "POST /serve | POST /publish | GET /poll | " +
                    "GET /stream | POST /session | POST /action | GET /actions | GET /keyset.json",
            });
        }

        if (req.method === "GET" && pathname === "/poll") {
            const qSid = urlObj.searchParams.get("surfaceId");
            if (qSid && a2uiHistory.has(qSid)) {
                const flist = a2uiFrames.get(qSid) ?? [];
                return send(200, {
                    rev,
                    epoch,
                    changed: true,
                    kind: "a2ui",
                    surfaceId: qSid,
                    append: false,
                    messages: a2uiHistory.get(qSid) ?? [],
                    snapshotMessages: a2uiHistory.get(qSid) ?? [],
                    frames: flist.map((x) => x.frame),
                });
            }
            const rawSince = Number(urlObj.searchParams.get("since") ?? "0");
            const since = Number.isFinite(rawSince) && rawSince >= 0 ? rawSince : 0;
            const clientEpoch = urlObj.searchParams.get("epoch") ?? "";
            const regressed = rawSince > rev ||
                (clientEpoch.length > 0 && clientEpoch !== epoch);
            if ((rev > since || regressed) && liveItem) {
                if (liveItem.kind === "a2ui") {
                    const flist = a2uiFrames.get(liveItem.surfaceId) ?? [];
                    const full = since === 0 || regressed ||
                        (flist.length > 0 && since < flist[0].rev);
                    const picked = full
                        ? flist.map((x) => x.frame)
                        : flist.filter((x) => x.rev > since).map((x) => x.frame);
                    const framesOut = picked.length > 0
                        ? picked
                        : (liveItem.frame ? [liveItem.frame] : []);
                    const mergedMsgs = full
                        ? liveItem.snapshotMessages
                        : framesOut.flatMap((f) => f.messages);
                    const isAppend = !full && framesOut.length > 0 &&
                        framesOut.every((f) => f.append === true);
                    return send(200, {
                        ...liveItem,
                        rev,
                        epoch,
                        reset: regressed,
                        changed: true,
                        append: isAppend,
                        messages: mergedMsgs,
                        frames: framesOut,
                    });
                }
                return send(200, {
                    ...liveItem,
                    rev,
                    epoch,
                    reset: regressed,
                    changed: true,
                });
            }
            return send(200, {
                rev,
                epoch,
                ...(regressed ? { reset: true } : {}),
                changed: false,
            });
        }

        if (req.method === "GET" && pathname === "/stream") {
            res.writeHead(200, {
                ...corsHeaders,
                "content-type": "text/event-stream; charset=utf-8",
                "cache-control": "no-cache, no-transform",
                connection: "keep-alive",
            });
            const flist = liveItem?.kind === "a2ui"
                ? (a2uiFrames.get(liveItem.surfaceId) ?? []).map((x) => x.frame)
                : [];
            const initial = liveItem
                ? {
                    ...liveItem,
                    rev,
                    epoch,
                    changed: true,
                    ...(liveItem.kind === "a2ui"
                        ? {
                            append: false,
                            messages: liveItem.snapshotMessages,
                            frames: flist.length > 0
                                ? flist
                                : (liveItem.frame ? [liveItem.frame] : []),
                        }
                        : {}),
                }
                : { rev, epoch, changed: false };
            res.write(`data: ${JSON.stringify(initial)}\n\n`);
            sseClients.add(res);
            req.on("close", () => { sseClients.delete(res); });
            return;
        }

        if (req.method === "POST" && pathname === "/admin/epoch-reset") {
            if (dataPlaneOnly) {
                return send(403, { ok: false, error: "Control Plane deshabilitado (--data-plane-only)" });
            }
            let raw;
            try { raw = await readRawBody(req, 64 * 1024); } catch {
                return send(400, { ok: false, error: "body ilegible" });
            }
            const auth = await verifyControlPlaneAuth(req, raw, pathname);
            if (!auth.ok) return send(401, { ok: false, error: auth.error });
            let resetObj;
            try { resetObj = raw ? JSON.parse(raw) : {}; } catch {
                return send(400, { ok: false, error: "body no es JSON" });
            }
            if (!rootPubkey) {
                return send(400, { ok: false, error: "gateway sin --root-pubkey/--pubkey para verificar epoch-reset" });
            }
            const v = await verifySignedEpochReset(resetObj, makeVerifier(null), {
                rootKeys: [rootPubkey],
                ...(expectedAud ? { expectedAud } : {}),
                currentEpochSeq: lastSignedEpochReset?.epochSeq ?? 0,
            });
            if (!v.ok) {
                return send(400, { ok: false, diagnostics: v.diagnostics });
            }
            lastSignedEpochReset = resetObj;
            seqFloor = resetObj.newSeqFloor;
            rev += 1;
            saveState();
            broadcastLive({
                kind: "epoch-reset",
                epochReset: resetObj,
                rev,
                epoch,
                changed: true,
            });
            return send(200, { ok: true, rev, epochSeq: resetObj.epochSeq, seqFloor });
        }

        if (req.method === "POST" && pathname === "/admin/keyset") {
            if (dataPlaneOnly) {
                return send(403, { ok: false, error: "Control Plane deshabilitado (--data-plane-only)" });
            }
            let raw;
            try { raw = await readRawBody(req, 256 * 1024); } catch {
                return send(400, { ok: false, error: "body ilegible" });
            }
            const auth = await verifyControlPlaneAuth(req, raw, pathname);
            if (!auth.ok) return send(401, { ok: false, error: auth.error });
            let ksObj;
            try { ksObj = raw ? JSON.parse(raw) : {}; } catch {
                return send(400, { ok: false, error: "body no es JSON" });
            }
            if (!rootPubkey) {
                return send(400, { ok: false, error: "gateway sin --root-pubkey/--pubkey para verificar keyset" });
            }
            const v = await verifySignedKeyset(ksObj, makeVerifier(null), {
                rootKeys: [rootPubkey],
                ...(expectedAud ? { expectedAud } : {}),
                ...(currentKeyset ? { lastKeysetVersion: currentKeyset.keysetVersion } : {}),
            });
            if (!v.ok) {
                return send(400, { ok: false, diagnostics: v.diagnostics });
            }
            currentKeyset = ksObj;
            return send(200, { ok: true, keysetVersion: ksObj.keysetVersion });
        }

        if (req.method === "GET" && pathname === "/actions") {
            if (dataPlaneOnly) {
                return send(403, { ok: false, error: "Control Plane deshabilitado (--data-plane-only)" });
            }
            const auth = await verifyControlPlaneAuth(req, "", pathname);
            if (!auth.ok) return send(401, { ok: false, error: auth.error });
            const clear = urlObj.searchParams.get("clear") === "1";
            const copy = actionsLog.slice();
            if (clear) {
                actionsLog.length = 0;
                saveState();
            }
            return send(200, { actions: copy });
        }

        if (req.method === "POST" && pathname === "/action") {
            let act;
            try { act = await readJsonBody(req, maxActionBytes); } catch (err) {
                if (err?.code === "BODY_TOO_LARGE") {
                    return send(413, {
                        ok: false,
                        diagnostics: [{
                            rule: "sdui.gateway.body_too_large", class: "schema",
                            severity: "error", message: err.message,
                        }],
                    });
                }
                return send(400, {
                    ok: false,
                    diagnostics: [{
                        rule: "sdui.gateway.body", class: "schema",
                        severity: "error", message: "body no es JSON",
                    }],
                });
            }
            const validKind = act !== null && typeof act === "object" &&
                !Array.isArray(act) &&
                typeof act.kind === "string" && actionKindRe.test(act.kind);
            const validPlatform = act?.platform === undefined ||
                (typeof act.platform === "string" && act.platform.length <= 32);
            const validPayload = act?.payload === undefined ||
                (act.payload !== null && typeof act.payload === "object" &&
                    !Array.isArray(act.payload));
            if (!validKind || !validPlatform || !validPayload) {
                return send(400, {
                    ok: false,
                    diagnostics: [{
                        rule: "sdui.gateway.action",
                        class: "schema",
                        severity: "error",
                        message: "action exige objeto {kind:string, platform?:string, payload?:object}",
                    }],
                });
            }
            let popVerified = false;
            let isolated = undefined;
            if (requireActionPop || act.clientSig !== undefined) {
                const regPub = typeof act.sessionId === "string"
                    ? sessionKeys.get(act.sessionId) : undefined;
                if (requireActionPop && !regPub) {
                    return send(401, {
                        ok: false,
                        diagnostics: [{
                            rule: "sdui.action.session_unknown",
                            class: "intent-auth",
                            severity: "error",
                            message: "sesión no registrada en POST /session (PoP requerido)",
                        }],
                    });
                }
                const lastSeq = typeof act.sessionId === "string"
                    ? sessionActionSeq.get(act.sessionId) : undefined;
                const v = await verifySignedAction(act, makeVerifier(null), {
                    ...(regPub ? { sessionPubKey: regPub } : {}),
                    ...(knownFrameHashes.size > 0 ? { knownFrameHashes } : {}),
                    ...(lastSeq !== undefined ? { lastActionSeq: lastSeq } : {}),
                    seenNonces: seenActionNonces,
                });
                if (!v.ok) {
                    return send(401, { ok: false, diagnostics: v.diagnostics });
                }
                popVerified = true;
                sessionActionSeq.set(act.sessionId, act.actionSeq);
                seenActionNonces.add(act.nonce);
                if (seenActionNonces.size > 2000) seenActionNonces.clear();
                isolated = isolateUntrustedActionData(act);
            } else if (Array.isArray(act.untrustedInputPaths) && act.untrustedInputPaths.length > 0) {
                isolated = isolateUntrustedActionData({
                    version: 1,
                    sessionId: act.sessionId ?? "anon",
                    surfaceId: act.surfaceId ?? "default",
                    frameHash: act.frameHash ?? "",
                    actionSeq: act.actionSeq ?? 1,
                    nonce: act.nonce ?? "00000000",
                    ts: Date.now(),
                    kind: act.kind,
                    platform: act.platform,
                    payload: act.payload,
                    untrustedInputPaths: act.untrustedInputPaths,
                });
            }
            const entry = {
                ts: Date.now(),
                kind: act.kind,
                popVerified,
                ...(act.platform !== undefined ? { platform: act.platform } : {}),
                ...(act.payload !== undefined ? { payload: act.payload } : {}),
                ...(isolated ? { isolated } : {}),
            };
            actionsLog.push(entry);
            if (actionsLog.length > 50) actionsLog.shift();
            saveState();
            console.error(`[sdui] action ← ${JSON.stringify(entry)}`);
            return send(200, { ok: true, popVerified, count: actionsLog.length });
        }

        if (req.method === "POST" && pathname === "/publish") {
            if (dataPlaneOnly) {
                return send(403, { ok: false, error: "Control Plane deshabilitado (--data-plane-only)" });
            }
            let rawPub;
            let pub;
            try {
                rawPub = await readRawBody(req);
                pub = rawPub ? JSON.parse(rawPub) : {};
            } catch (err) {
                if (err?.code === "BODY_TOO_LARGE") {
                    return send(413, {
                        diagnostics: [{
                            rule: "sdui.gateway.body_too_large", class: "schema",
                            severity: "error", message: err.message,
                        }],
                    });
                }
                return send(400, {
                    diagnostics: [{
                        rule: "sdui.gateway.body", class: "schema",
                        severity: "error", message: "body no es JSON",
                    }],
                });
            }
            const auth = await verifyControlPlaneAuth(req, rawPub, pathname);
            if (!auth.ok) {
                return send(401, {
                    ok: false,
                    diagnostics: [{
                        rule: "sdui.gateway.auth",
                        class: "intent-auth",
                        severity: "error",
                        message: auth.error,
                    }],
                });
            }
            const kind = pub?.kind ?? (Array.isArray(pub?.messages) ? "a2ui" : "sdui");
            if (kind === "a2ui") {
                const msgs = pub?.messages;
                if (!Array.isArray(msgs) || msgs.length === 0) {
                    return send(400, {
                        ok: false,
                        diagnostics: [{
                            rule: "sdui.a2ui.messages", class: "schema",
                            severity: "error", message: "messages[] requerido para kind=a2ui",
                        }],
                    });
                }
                const append = pub?.append === true;
                const surfaceId = inferA2uiSurfaceId(msgs, pub?.surfaceId) ?? "agente";
                const prevHist = append ? (a2uiHistory.get(surfaceId) ?? []) : [];

                const scratch = createA2uiRenderer();
                for (const bm of prevHist) scratch.apply(bm);
                const applyDiags = promoteA2uiRejects(
                    msgs.flatMap((m) => scratch.apply(m)),
                );
                const diags = [
                    ...applyDiags,
                    ...scratch.envelopeDiagnostics(surfaceId),
                ];
                const env = scratch.envelope(surfaceId);
                if (env) {
                    const effManifest = pub?.manifest && typeof pub.manifest === "object"
                        ? pub.manifest : (manifest ?? DEFAULT_A2UI_MANIFEST);
                    const v = validateEnvelope(env, { manifest: effManifest });
                    diags.push(...v.diagnostics);
                }
                if (diags.some((d) => d.severity === "error")) {
                    return send(400, { ok: false, diagnostics: diags });
                }

                const frameVer = typeof pub?.a2ui === "number" ? pub.a2ui : A2UI_WIRE_VERSION;
                let frame = {
                    a2ui: frameVer,
                    surfaceId,
                    append,
                    messages: msgs,
                    ...(typeof pub?.aud === "string" ? { aud: pub.aud } : {}),
                    ...(typeof pub?.tenant === "string" ? { tenant: pub.tenant } : {}),
                    ...(typeof pub?.sessionId === "string" ? { sessionId: pub.sessionId } : {}),
                    ...(typeof pub?.seq === "number" ? { seq: pub.seq } : {}),
                    ...(typeof pub?.notBefore === "number" ? { notBefore: pub.notBefore } : {}),
                    ...(typeof pub?.notAfter === "number" ? { notAfter: pub.notAfter } : {}),
                    ...(pub?.prevHash !== undefined ? { prevHash: pub.prevHash } : {}),
                    ...(typeof pub?.snapshotHash === "string" ? { snapshotHash: pub.snapshotHash } : {}),
                    ...(pub?.sig ? { sig: pub.sig } : {}),
                };
                if (expectedAud && frame.aud !== expectedAud) {
                    return send(400, {
                        ok: false,
                        diagnostics: [{
                            rule: "sdui.ctx.aud", class: "intent-auth", severity: "error",
                            message: `aud="${String(frame.aud)}" !== esperado "${expectedAud}"`,
                        }],
                    });
                }
                if (devAutosign && gatewayPrivPem && (!frame.sig || pub?.sign === true)) {
                    const nextSeq = typeof frame.seq === "number" && frame.seq >= seqFloor
                        ? frame.seq : seqFloor;
                    seqFloor = nextSeq + 1;
                    frame.seq = nextSeq;
                    if (frameVer >= 2 && frame.prevHash === undefined) {
                        frame.prevHash = append ? (a2uiLastHash.get(surfaceId) ?? null) : null;
                    }
                    frame = signA2uiWithPem(
                        frame, gatewayPrivPem, pub?.kid ?? frame.sig?.kid ?? defaultKid);
                } else if (typeof frame.seq === "number") {
                    if (frame.seq < seqFloor) {
                        return send(409, {
                            ok: false,
                            diagnostics: [{
                                rule: "sdui.env.rollback",
                                class: "intent-auth",
                                severity: "error",
                                message: `seq ${frame.seq} < seqFloor ${seqFloor} del gateway`,
                                expected: `>= ${seqFloor}`,
                                actual: String(frame.seq),
                            }],
                        });
                    }
                    seqFloor = frame.seq + 1;
                }
                if (frameVer >= 2 && append && frame.prevHash !== undefined) {
                    const wantPrev = a2uiLastHash.get(surfaceId) ?? null;
                    if (wantPrev !== null && frame.prevHash !== wantPrev) {
                        return send(409, {
                            ok: false,
                            diagnostics: [{
                                rule: "sdui.a2ui.chain_broken",
                                class: "intent-auth",
                                severity: "error",
                                message: `prevHash="${String(frame.prevHash)}" !== "${wantPrev}"`,
                                expected: wantPrev,
                                actual: String(frame.prevHash),
                            }],
                        });
                    }
                }
                if (requireSig) {
                    const v = await verifyA2uiSignature(frame, makeVerifier(pubkey));
                    if (!v.ok) {
                        return send(400, { ok: false, diagnostics: v.diagnostics });
                    }
                }

                if (!append) {
                    a2uiRenderer.dispose(surfaceId);
                    a2uiHistory.set(surfaceId, []);
                    a2uiFrames.set(surfaceId, []);
                }
                for (const m of msgs) a2uiRenderer.apply(m);
                const snapshotMessages = [...prevHist, ...msgs];
                a2uiHistory.set(surfaceId, snapshotMessages);
                const fHash = a2uiFrameHash(frame);
                a2uiLastHash.set(surfaceId, fHash);
                knownFrameHashes.add(fHash);
                if (knownFrameHashes.size > 500) knownFrameHashes.clear();
                rev += 1;
                const nextFrames = [...(a2uiFrames.get(surfaceId) ?? []), { rev, frame }];
                a2uiFrames.set(surfaceId, nextFrames);
                liveItem = {
                    rev,
                    kind: "a2ui",
                    a2ui: frameVer,
                    surfaceId,
                    append,
                    messages: msgs,
                    snapshotMessages,
                    seq: frame.seq ?? null,
                    frameHash: fHash,
                    ...(frame.sig ? { sig: frame.sig } : {}),
                    frame,
                    updatedAt: Date.now(),
                };
                saveState();
                broadcastLive({
                    ...liveItem,
                    epoch,
                    frames: [frame],
                    changed: true,
                });
                return send(200, {
                    ok: true,
                    rev,
                    seq: frame.seq ?? null,
                    frameHash: fHash,
                    signed: Boolean(frame.sig),
                    kind: "a2ui",
                    surfaceId,
                    diagnostics: diags,
                });
            }

            const docName = typeof pub?.doc === "string" && docIdRe.test(pub.doc)
                ? pub.doc : "home";
            let env = pub?.envelope;
            if (!env || typeof env !== "object") {
                return send(400, {
                    diagnostics: [{
                        rule: "sdui.gateway.envelope", class: "schema",
                        severity: "error", message: "envelope requerido para kind=sdui",
                    }],
                });
            }
            env = { ...env };
            if (expectedAud && env.aud !== expectedAud) {
                return send(400, {
                    ok: false,
                    diagnostics: [{
                        rule: "sdui.ctx.aud", class: "intent-auth", severity: "error",
                        message: `aud="${String(env.aud)}" !== esperado "${expectedAud}"`,
                    }],
                });
            }
            if (env.docId !== undefined && env.docId !== docName) {
                return send(400, {
                    ok: false,
                    diagnostics: [{
                        rule: "sdui.ctx.doc", class: "intent-auth", severity: "error",
                        message: `docId="${env.docId}" !== doc="${docName}"`,
                    }],
                });
            }
            if (devAutosign && gatewayPrivPem && (!env.sig || pub?.sign === true)) {
                const nextSeq = typeof env.seq === "number" && env.seq >= seqFloor
                    ? env.seq : seqFloor;
                seqFloor = nextSeq + 1;
                env.seq = nextSeq;
                if (!env.etag) env.etag = `${docName}@${nextSeq}`;
                env = signEnvelopeWithPem(
                    env, gatewayPrivPem, pub?.kid ?? env.sig?.kid ?? defaultKid);
            } else if (typeof env.seq === "number") {
                if (env.seq < seqFloor) {
                    return send(409, {
                        ok: false,
                        diagnostics: [{
                            rule: "sdui.env.rollback",
                            class: "intent-auth",
                            severity: "error",
                            message: `seq ${env.seq} < seqFloor ${seqFloor} del gateway`,
                            expected: `>= ${seqFloor}`,
                            actual: String(env.seq),
                        }],
                    });
                }
                seqFloor = env.seq + 1;
            }
            const pubOpts = pub?.manifest && typeof pub.manifest === "object"
                ? { ...vopts, manifest: pub.manifest }
                : vopts;
            const { ok, diagnostics } = validateEnvelope(env, pubOpts);
            if (!ok) {
                return send(400, { ok: false, diagnostics });
            }
            if (requireSig) {
                const v = await verifyEnvelopeSignature(env, makeVerifier(pubkey));
                if (!v.ok) {
                    return send(400, { ok: false, diagnostics: v.diagnostics });
                }
            }
            const eHash = envelopeHash(env);
            knownFrameHashes.add(eHash);
            docsMem.set(docName, env);
            rev += 1;
            liveItem = {
                rev,
                kind: "sdui",
                doc: docName,
                envelope: env,
                frameHash: eHash,
                updatedAt: Date.now(),
            };
            saveState();
            broadcastLive({ ...liveItem, epoch, changed: true });
            return send(200, {
                ok: true,
                rev,
                kind: "sdui",
                doc: docName,
                seq: env.seq ?? null,
                frameHash: eHash,
                signed: Boolean(env.sig),
                diagnostics,
            });
        }

        if (req.method !== "POST" || pathname !== "/serve") {
            return send(404, {
                error: "Rutas: POST /serve | POST /publish | GET /poll | GET /stream | POST /action | GET /actions",
            });
        }

        let req0;
        try { req0 = await readJsonBody(req); } catch (err) {
            if (err?.code === "BODY_TOO_LARGE") {
                return send(413, {
                    diagnostics: [{
                        rule: "sdui.gateway.body_too_large", class: "schema",
                        severity: "error", message: err.message,
                    }],
                });
            }
            return send(400, {
                diagnostics: [{
                    rule: "sdui.gateway.body", class: "schema",
                    severity: "error", message: "body no es JSON",
                }],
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
                    }],
                });
            }
        }
        // Validador condicional: el etag del cliente contra el del
        // documento cargado — igual → 304 sin cuerpo (la firma del
        // envelope cubre etag+ttl: un 304 de un tag firmado no puede
        // revivir una copia manipulada).
        if (env && typeof env.etag === "string" &&
            req0.etag === env.etag) {
            res.writeHead(304, corsHeaders);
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
                }],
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
                error: e.message,
            });
        }
    });
    const tryListen = (p, left) => {
        srv.once("error", (e) => {
            if (e?.code === "EADDRINUSE") {
                if (left > 0) {
                    console.error(`[sdui] :${p} ocupado — probando :${p + 1}`);
                    tryListen(p + 1, left - 1);
                    return;
                }
                console.error(
                    `[sdui] error: el puerto :${p} ya está ocupado ` +
                    `(¿otro gateway corriendo?). Detén el proceso previo ` +
                    `o usa --port <N> / --port-fallback.`,
                );
                process.exit(1);
            }
            throw e;
        });
        srv.listen(p, host, () => {
            console.error(`[sdui] gateway ${host}:${p} — POST /serve + /publish + GET /stream + /poll ` +
                `${requireSig ? "(firma exigida)" : "(sin firma)"}` +
                `${dataPlaneOnly ? " [DATA-PLANE-ONLY]" : ""}` +
                `${hasControlPlaneAuth ? " [AUTH]" : ""}` +
                (docsDir ? ` almacén=${resolve(docsDir)}` : " (sin --dir: memoria/inline)") +
                (p !== port ? ` (auto — :${port} ocupado)` : ""));
        });
    };
    tryListen(port, allowPortFallback ? 20 : 0);
}

if (sub === "mcp") {
    // Servidor MCP (JSON-RPC 2.0 sobre stdio, protocolo 2024-11-05).
    // stdout = protocolo; todo log va a stderr — nunca contaminar.
    const defaultGateway = flag("gateway") ?? "http://127.0.0.1:8471";
    const keyFile = flag("key");
    const defaultKid = flag("kid") ?? "app";
    const mcpAud = flag("aud");
    const mcpAuthToken = flag("auth-token") ?? process.env.ELUR_PUBLISH_TOKEN ?? null;
    const mcpPrivPem = keyFile && existsSync(resolve(keyFile))
        ? readFileSync(resolve(keyFile), "utf-8")
        : null;
    const mcpSigner = mcpPrivPem ? makePemSigner(mcpPrivPem, defaultKid) : null;
    const mcpLastFrameHash = new Map();
    const mcpControlHeaders = async (method, path, bodyStr) => {
        const hdrs = {};
        if (bodyStr !== undefined) hdrs["content-type"] = "application/json";
        if (mcpAuthToken) hdrs["authorization"] = `Bearer ${mcpAuthToken}`;
        if (mcpSigner) {
            Object.assign(hdrs, await signRfc9421Request(
                { method, path, body: bodyStr ?? "" },
                mcpSigner,
            ));
        }
        return hdrs;
    };
    let mcpSeq = 2;

    const tools = [
        {
            name: "sdui_catalog",
            description: "Vocabulario completo SDUI + A2UI: nodos IR, props " +
                "por plataforma (exact/approx/no), firmas exactas de Expr, intents, " +
                "wrappers (when/switch), secciones y esquema completo A2UI (mensajes, " +
                "props por componente, action, dynamicValues v0.9/v1.0, iconos). " +
                "Acepta filtros opcionales section/component/node/version.",
            inputSchema: {
                type: "object",
                properties: {
                    section: { type: "string" },
                    component: { type: "string" },
                    node: { type: "string" },
                    version: { type: "string" },
                },
            },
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
            description: "Baja el envelope y lo layoutea con el oráculo Taffy " +
                "(Flexbox L1 + CSS Grid) — rects por nodo + diagnósticos (est=texto " +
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
        {
            name: "a2ui_inspect",
            description: "Traduce mensajes Google A2UI (v0.9/v1.0: createSurface, " +
                "updateComponents, updateDataModel — completos o deltas sobre una " +
                "superficie ya publicada en el gateway) al dialecto SDUI y ejecuta " +
                "el oráculo Taffy + reglas layout/a11y",
            inputSchema: {
                type: "object",
                properties: {
                    messages: { type: "array", items: { type: "object" } },
                    surfaceId: { type: "string" },
                    gateway: { type: "string" },
                    viewport: { type: "string" },
                    platform: { type: "string" },
                },
                required: ["messages"],
            },
        },
        {
            name: "sdui_publish",
            description: "Inspecciona el envelope SDUI, lo firma con Ed25519 si " +
                "hay llave configurada y lo publica en vivo al gateway para " +
                "actualizar Web, Android y Linux sin recompilar",
            inputSchema: {
                type: "object",
                properties: {
                    envelope: { type: "object" },
                    doc: { type: "string" },
                    kid: { type: "string" },
                    gateway: { type: "string" },
                    manifest: { type: "object" },
                    platform: { type: "string" },
                    viewport: { type: "string" },
                },
                required: ["envelope"],
            },
        },
        {
            name: "a2ui_publish",
            description: "Valida e inspecciona mensajes Google A2UI y los publica " +
                "en vivo al gateway (`append:true` envía parches incrementales " +
                "`updateDataModel` O(1) sin remontar la vista)",
            inputSchema: {
                type: "object",
                properties: {
                    messages: { type: "array", items: { type: "object" } },
                    surfaceId: { type: "string" },
                    append: { type: "boolean" },
                    gateway: { type: "string" },
                    manifest: { type: "object" },
                    platform: { type: "string" },
                    viewport: { type: "string" },
                },
                required: ["messages"],
            },
        },
        {
            name: "sdui_actions",
            description: "Lee las acciones enviadas por el usuario desde la app " +
                "(`a2ui.action` con `dataModel`, eventos de formulario/botones)",
            inputSchema: {
                type: "object",
                properties: {
                    gateway: { type: "string" },
                    clear: { type: "boolean" },
                },
            },
        },
        {
            name: "sdui_schema",
            description: "Compila esquema estricto para constrained decoding / Structured Outputs (json-schema|openai|anthropic|gemini|gbnf)",
            inputSchema: {
                type: "object",
                properties: {
                    format: { type: "string" },
                    profile: { type: "string" },
                    version: { type: "string" },
                    components: { type: "array", items: { type: "string" } },
                },
            },
        },
        {
            name: "sdui_simulate",
            description: "Ejecuta un dry-run interactivo de eventos sintéticos (press/input/toggle/send) sobre un envelope en memoria",
            inputSchema: {
                type: "object",
                properties: {
                    envelope: { type: "object" },
                    events: { type: "array", items: { type: "object" } },
                },
                required: ["envelope", "events"],
            },
        },
        {
            name: "sdui_diff",
            description: "Compara un envelope propuesto contra el anterior (nodos, signals, intents/grants y regresiones de comportamiento verificadas en el reconciliador real)",
            inputSchema: {
                type: "object",
                properties: {
                    previous: { type: "object" },
                    envelope: { type: "object" },
                    events: {
                        type: "array",
                        description: "Guion opcional de eventos sintéticos adicionales para verificar equivalencia conductual",
                        items: { type: "object" },
                    },
                },
                required: ["envelope"],
            },
        },
        {
            name: "a2ui_call_renderer",
            description: "Envía callRendererFunction A2UI v1.0 al cliente a través del gateway",
            inputSchema: {
                type: "object",
                properties: {
                    surfaceId: { type: "string" },
                    callId: { type: "string" },
                    call: { type: "string" },
                    args: { type: "object" },
                    gateway: { type: "string" },
                },
                required: ["callId", "call"],
            },
        },
        {
            name: "a2ui_request_permission",
            description: "Empuja un frame firmado requestPermission A2UI v1.0 al cliente en tiempo real",
            inputSchema: {
                type: "object",
                properties: {
                    surfaceId: { type: "string" },
                    permission: { type: "string" },
                    mode: { type: "string", enum: ["request", "check"] },
                    statusPath: { type: "string" },
                    deniedMessage: { type: "string" },
                    onResultEvent: { type: "string" },
                    gateway: { type: "string" },
                },
                required: ["permission"],
            },
        },
    ];
    const reply = (id, result) =>
        console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
    const fail = (id, code, message) =>
        console.log(JSON.stringify(
            { jsonrpc: "2.0", id, error: { code, message } }));
    const dedupDiags = (...lists) => {
        const seen = new Set();
        const out = [];
        for (const list of lists) {
            for (const d of list ?? []) {
                const key = `${d.rule}|${d.nodeId ?? ""}|${d.message}`;
                if (!seen.has(key)) {
                    seen.add(key);
                    out.push(d);
                }
            }
        }
        return out;
    };
    const hydrateA2uiBaseline = async (messages, explicitSid, gwUrl) => {
        if (!Array.isArray(messages) || messages.length === 0) return [];
        const targetSid = inferA2uiSurfaceId(messages, explicitSid);
        const hasCreate = messages.some((m) =>
            m?.createSurface !== undefined &&
            (!targetSid || m.createSurface?.surfaceId === targetSid));
        if (hasCreate) return [];
        const gw = String(gwUrl ?? defaultGateway).replace(/\/+$/, "");
        const qs = targetSid ? `&surfaceId=${encodeURIComponent(targetSid)}` : "";
        try {
            const r = await fetch(`${gw}/poll?since=0${qs}`, {
                signal: AbortSignal.timeout(1500),
            });
            if (!r.ok) return [];
            const data = await r.json();
            return Array.isArray(data?.snapshotMessages) ? data.snapshotMessages : [];
        } catch {
            return [];
        }
    };
    const syncMcpSeq = async (gw, explicitSeq) => {
        try {
            const info = await (await fetch(`${gw}/`, {
                signal: AbortSignal.timeout(1500),
            })).json();
            if (typeof info?.seqFloor === "number" && info.seqFloor > mcpSeq) {
                mcpSeq = info.seqFloor;
            }
        } catch { /* gateway offline o sin seqFloor — usa mcpSeq local */ }
        const nextSeq = typeof explicitSeq === "number" && explicitSeq >= mcpSeq
            ? explicitSeq : mcpSeq;
        mcpSeq = nextSeq + 1;
        return nextSeq;
    };
    const callTool = async (name, a) => {
        if (name === "sdui_catalog") {
            return buildCatalog(a ?? {});
        }
        if (name === "sdui_schema") {
            return compileSduiSchema({
                format: typeof a?.format === "string" ? a.format : "json-schema",
                profile: a?.profile === "full" ? "full" : "compact",
                version: a?.version === "0.9" ? "0.9" : "1.0",
                components: Array.isArray(a?.components) ? a.components : undefined,
            });
        }
        if (name === "sdui_simulate") {
            return simulateEnvelope(a?.envelope, Array.isArray(a?.events) ? a.events : []);
        }
        if (name === "sdui_diff") {
            return diffEnvelopes(
                a?.previous ?? null,
                a?.envelope,
                Array.isArray(a?.events) ? { events: a.events } : undefined,
            );
        }
        if (name === "a2ui_inspect") {
            const baselineMessages = await hydrateA2uiBaseline(
                a?.messages, a?.surfaceId, a?.gateway);
            return inspectA2uiMessages(a?.messages, {
                surfaceId: a?.surfaceId,
                viewport: a?.viewport,
                platform: a?.platform,
                manifest: a?.manifest,
                baselineMessages,
            });
        }
        if (name === "sdui_actions") {
            const gw = String(a?.gateway ?? defaultGateway).replace(/\/+$/, "");
            const q = a?.clear ? "?clear=1" : "";
            const hdrs = await mcpControlHeaders("GET", `/actions${q}`, "");
            const r = await fetch(`${gw}/actions${q}`, { headers: hdrs });
            return await r.json();
        }
        if (name === "a2ui_call_renderer") {
            const gw = String(a?.gateway ?? defaultGateway).replace(/\/+$/, "");
            const rpcMsg = {
                version: "1.0",
                callRendererFunction: {
                    surfaceId: a?.surfaceId,
                    callId: String(a?.callId ?? ""),
                    functionCall: { call: String(a?.call ?? ""), args: a?.args ?? {} },
                },
            };
            const bodyStr = JSON.stringify(rpcMsg);
            const hdrs = await mcpControlHeaders("POST", "/rpc/response", bodyStr);
            const r = await fetch(`${gw}/rpc/response`, {
                method: "POST",
                headers: hdrs,
                body: bodyStr,
            });
            const data = await r.json();
            return { ...data, sent: rpcMsg };
        }
        if (name === "a2ui_request_permission") {
            const sid = typeof a?.surfaceId === "string" && a.surfaceId ? a.surfaceId : "home";
            const perm = typeof a?.permission === "string" ? a.permission.trim() : "";
            if (!perm) return { ok: false, published: false, error: "permission es requerido" };
            const msgObj = {
                version: "1.0",
                requestPermission: {
                    surfaceId: sid,
                    permission: perm,
                    mode: a?.mode === "check" ? "check" : "request",
                    ...(typeof a?.statusPath === "string" ? { statusPath: a.statusPath } : {}),
                    ...(typeof a?.deniedMessage === "string" ? { deniedMessage: a.deniedMessage } : {}),
                    ...(typeof a?.onResultEvent === "string" ? { onResultEvent: a.onResultEvent } : {}),
                },
            };
            return callTool("a2ui_publish", {
                surfaceId: sid,
                append: true,
                messages: [msgObj],
                ...(a?.gateway ? { gateway: a.gateway } : {}),
            });
        }
        if (name === "a2ui_publish") {
            const append = a?.append === true;
            const gw = String(a?.gateway ?? defaultGateway).replace(/\/+$/, "");
            const baselineMessages = append
                ? await hydrateA2uiBaseline(a?.messages, a?.surfaceId, gw)
                : [];
            let checkDiags = [];
            if (!append || baselineMessages.length > 0) {
                const check = inspectA2uiMessages(a?.messages, {
                    surfaceId: a?.surfaceId,
                    platform: a?.platform,
                    viewport: a?.viewport,
                    manifest: a?.manifest,
                    baselineMessages,
                });
                checkDiags = check.diagnostics;
                if (!check.ok) {
                    return {
                        ok: false,
                        published: false,
                        diagnostics: check.diagnostics,
                    };
                }
            }
            const surfaceId = inferA2uiSurfaceId(a?.messages, a?.surfaceId) ?? "agente";
            let prevHash = null;
            if (append) {
                prevHash = mcpLastFrameHash.get(surfaceId) ?? null;
                if (prevHash === null) {
                    try {
                        const pr = await fetch(`${gw}/poll?since=0&surfaceId=${encodeURIComponent(surfaceId)}`, {
                            signal: AbortSignal.timeout(1500),
                        });
                        if (pr.ok) {
                            const pd = await pr.json();
                            const flist = Array.isArray(pd?.frames) ? pd.frames : [];
                            if (flist.length > 0) {
                                prevHash = a2uiFrameHash(flist[flist.length - 1]);
                            }
                        }
                    } catch { /* sin baseline remoto */ }
                }
            }
            const aud = typeof a?.aud === "string" ? a.aud : mcpAud;
            let frame = {
                a2ui: A2UI_WIRE_VERSION,
                surfaceId,
                append,
                messages: a?.messages,
                prevHash,
                ...(aud ? { aud } : {}),
            };
            if (mcpPrivPem) {
                frame.seq = await syncMcpSeq(gw, a?.seq);
                frame = signA2uiWithPem(frame, mcpPrivPem, a?.kid ?? defaultKid);
            }
            const bodyStr = JSON.stringify({
                kind: "a2ui",
                ...frame,
                kid: a?.kid ?? defaultKid,
                ...(a?.manifest ? { manifest: a.manifest } : {}),
            });
            const hdrs = await mcpControlHeaders("POST", "/publish", bodyStr);
            const r = await fetch(`${gw}/publish`, {
                method: "POST",
                headers: hdrs,
                body: bodyStr,
            });
            const data = await r.json();
            if (r.ok && data.ok !== false) {
                mcpLastFrameHash.set(surfaceId, a2uiFrameHash(frame));
            }
            return {
                ...data,
                published: r.ok && data.ok !== false,
                status: r.status,
                diagnostics: dedupDiags(checkDiags, data.diagnostics),
            };
        }
        const env = a?.envelope;
        if (!env || typeof env !== "object") {
            throw new Error("envelope requerido");
        }
        const mft = a.manifest ? { manifest: a.manifest } : {};
        const plat = a.platform &&
            CAPABILITY_PLATFORMS.includes(a.platform)
            ? a.platform : undefined;
        if (name === "sdui_validate") {
            return validateEnvelope(env, { ...mft, platform: plat });
        }
        if (name === "sdui_lower") {
            const rootFor = plat && env.doc?.root
                ? applyPlatformFallbacks(env.doc.root, plat)
                : env.doc?.root;
            const lm = mountEnvelope(
                { ...env, doc: { ...env.doc, root: rootFor } },
                {}, { ...mft, platform: plat });
            return {
                document: lm.document,
                diagnostics: lm.diagnostics,
            };
        }
        if (name === "sdui_render" || name === "sdui_inspect") {
            if (name === "sdui_inspect" && Array.isArray(a.viewports) && a.viewports.length > 0) {
                const profiles = a.viewports.map((vp) => {
                    const r = inspectEnvelopeWithOracle(env, {
                        viewport: String(vp),
                        platform: plat,
                        manifest: a.manifest,
                        runRules: true,
                    });
                    return {
                        viewport: String(vp),
                        ok: r.diagnostics.every((d) => d.severity !== "error"),
                        nodes: r.nodes,
                        diagnostics: r.diagnostics,
                        ...(a.renderPreview ? { previewSvg: renderWireframeSvg(r.nodes) } : {}),
                    };
                });
                return { ok: profiles.every((p) => p.ok), profiles };
            }
            const res = inspectEnvelopeWithOracle(env, {
                viewport: a.viewport,
                platform: plat,
                manifest: a.manifest,
                runRules: name === "sdui_inspect",
            });
            return {
                nodes: res.nodes,
                diagnostics: res.diagnostics,
                oracleAvailable: res.oracleAvailable,
                ...(a.renderPreview ? { previewSvg: renderWireframeSvg(res.nodes) } : {}),
            };
        }
        if (name === "sdui_publish") {
            const inspected = inspectEnvelopeWithOracle(env, {
                viewport: a.viewport,
                platform: plat,
                manifest: a.manifest,
                runRules: true,
            });
            if (!inspected.ok) {
                return {
                    ok: false,
                    published: false,
                    diagnostics: inspected.diagnostics,
                };
            }
            let outEnv = { ...env };
            const docName = typeof a.doc === "string" && a.doc ? a.doc : "home";
            const gw = String(a?.gateway ?? defaultGateway).replace(/\/+$/, "");
            const aud = typeof a?.aud === "string" ? a.aud : mcpAud;
            if ((outEnv.sdui ?? SDUI_VERSION) >= 2) {
                if (!outEnv.docId) outEnv.docId = docName;
                if (aud && !outEnv.aud) outEnv.aud = aud;
            }
            if (mcpPrivPem) {
                outEnv.seq = await syncMcpSeq(gw, outEnv.seq);
                if (!outEnv.etag) outEnv.etag = `${docName}@${outEnv.seq}`;
                outEnv = signEnvelopeWithPem(
                    outEnv, mcpPrivPem, a.kid ?? outEnv.sig?.kid ?? defaultKid);
            }
            const bodyStr = JSON.stringify({
                kind: "sdui",
                doc: docName,
                envelope: outEnv,
                kid: a.kid ?? defaultKid,
                ...(a.manifest ? { manifest: a.manifest } : {}),
            });
            const hdrs = await mcpControlHeaders("POST", "/publish", bodyStr);
            const r = await fetch(`${gw}/publish`, {
                method: "POST",
                headers: hdrs,
                body: bodyStr,
            });
            const data = await r.json();
            return {
                ...data,
                published: r.ok && data.ok !== false,
                status: r.status,
                diagnostics: dedupDiags(inspected.diagnostics, data.diagnostics),
            };
        }
        throw new Error(`tool desconocida: ${name}`);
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
                capabilities: {
                    tools: {},
                    resources: { subscribe: true },
                    prompts: {},
                },
            });
        } else if (method === "resources/list") {
            reply(id, {
                resources: [
                    { uri: "elur://catalog", name: "Catálogo Elur SDUI/A2UI", mimeType: "application/json" },
                    { uri: "elur://actions/recent", name: "Acciones recientes del usuario", mimeType: "application/json" },
                ],
            });
        } else if (method === "resources/read") {
            const uri = String(params?.uri ?? "");
            if (uri === "elur://catalog") {
                reply(id, {
                    contents: [{ uri, mimeType: "application/json", text: JSON.stringify(buildCatalog({})) }],
                });
            } else {
                reply(id, { contents: [{ uri, mimeType: "application/json", text: "{}" }] });
            }
        } else if (method === "prompts/list") {
            reply(id, {
                prompts: [
                    { name: "design_screen", description: "Diseña una superficie A2UI v1.0 responsive" },
                    { name: "build_form", description: "Formulario A2UI v1.0 con @checks" },
                    { name: "patch_data", description: "Parche O(1) updateDataModel" },
                ],
            });
        } else if (method === "prompts/get") {
            reply(id, {
                messages: [{
                    role: "user",
                    content: {
                        type: "text",
                        text: "Usa sdui_schema para constrained decoding, valida con sdui_inspect/sdui_simulate y publica con a2ui_publish.",
                    },
                }],
            });
        } else if (method === "tools/list") {
            reply(id, { tools });
        } else if (method === "tools/call") {
            try {
                const result = await callTool(
                    params?.name, params?.arguments ?? {});
                const content = [{
                    type: "text",
                    text: JSON.stringify(result),
                }];
                if (params?.arguments?.renderPreview && Array.isArray(result?.nodes) && result.nodes.length > 0) {
                    content.push(makeMcpImageBlock(result.nodes));
                }
                reply(id, { content });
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
