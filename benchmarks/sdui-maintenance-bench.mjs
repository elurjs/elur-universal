#!/usr/bin/env bun
// benchmarks/sdui-maintenance-bench.mjs — Benchmark reproducible de
// mantenimiento iterativo de una app multiplataforma SDUI/A2UI v2.
//
// Mide la pregunta clave para ingeniería con agentes de IA:
// ¿sigue haciendo lo correcto la aplicación después de 10 mutaciones
// sucesivas (validación, rutas, formularios a medio llenar, escalado de
// modelo, reconexión anti-replay, eject→promote, regresiones silenciosas
// de comportamiento, overflow Taffy WASM y ataques criptográficos)?
//
// Uso:
//   bun benchmarks/sdui-maintenance-bench.mjs
//   bun benchmarks/sdui-maintenance-bench.mjs --json

import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { transformSync } from "esbuild";
import { signal } from "@elurjs/core/signals";
import { ui } from "../src/ir/ui.ts";
import { createReconciler } from "../src/reconciler/reconciler.ts";
import { A2UI_BASIC_CATALOG_V1, a2uiSignalName } from "../src/sdui/a2ui.ts";
import { createA2uiSurface } from "../src/sdui/a2uiSurface.ts";
import { fetchServed } from "../src/sdui/client.ts";
import { checkEjectPromoteEquivalence } from "../src/sdui/codegen.ts";
import { elurExpr, elurMachine } from "../src/sdui/codegenRuntime.ts";
import {
    mountEnvelope,
    SDUI_VERSION,
} from "../src/sdui/envelope.ts";
import { profileFromRuntime } from "../src/sdui/gateway.ts";
import { diffEnvelopes, simulateEnvelope } from "../src/sdui/feedback.ts";
import { createActionOutbox } from "../src/sdui/offlineCache.ts";
import {
    a11yRules,
    irToOracleInput,
    layoutRules,
    parseOracleRects,
} from "../src/sdui/oracle.ts";
import {
    createWebCryptoSigner,
    createWebCryptoVerifier,
} from "../packages/sdui-server/src/index.ts";
import { sigPayload, verifyEnvelopeSignature } from "../src/sdui/sign.ts";
import { createWasmOracle } from "../src/sdui/wasmOracle.ts";

const jsonMode = process.argv.includes("--json");

const steps = [];
const record = (id, name, ok, metrics) => {
    steps.push({ id, name, ok, ...metrics });
};

// 1. Superficie inicial A2UI v1.0 con firma Ed25519 v2
const signer = await createWebCryptoSigner("bench-key");
const verifyEd = createWebCryptoVerifier();
const signEnv = async (env) => ({ ...env, sig: await signer.sign(sigPayload(env)) });
const verifyEnv = async (env) => {
    const res = await verifyEnvelopeSignature(env, verifyEd);
    return res.ok;
};
const t1 = performance.now();
let mounts = 0;
let renderOps = 0;
const emittedActions = [];
const navLog = [];
const surface = createA2uiSurface("ops", {
    mount: (m) => {
        mounts++;
        const rec = createReconciler({
            ir: m.document,
            signals: m.signals,
            handlers: m.handlers,
            emit: () => {
                renderOps++;
            },
        });
        return { destroy: () => rec.dispose() };
    },
    actions: {
        "a2ui.action": (args) => emittedActions.push(args),
    },
    nav: (to) => navLog.push(to),
});

surface.apply({
    version: "1.0",
    createSurface: {
        surfaceId: "ops",
        catalogId: A2UI_BASIC_CATALOG_V1,
        sendDataModel: true,
        dataModel: {
            forecast: "120 unidades",
            draftNotes: "Revisar lote Norte",
            email: "",
            count: 0,
        },
        components: [
            { id: "root", component: "Column", children: ["title", "notes", "emailField"] },
            { id: "title", component: "Text", text: { "@path": "/forecast" } },
            { id: "notes", component: "TextField", label: "Notas", value: { "@path": "/draftNotes" } },
            {
                id: "emailField",
                component: "TextField",
                label: "Correo",
                value: { "@path": "/email" },
                "@checks": [
                    { valid: false, code: "ERR_EMAIL", severity: "warning", message: "Correo requerido" },
                ],
            },
        ],
    },
});
const env1 = surface.renderer.envelope("ops");
const signed1 = await signEnv({ ...env1, sdui: 2, seq: 1, docId: "ops", aud: "com.elur.bench" });
const sigOk1 = await verifyEnv(signed1);
record(1, "Superficie inicial A2UI v1.0 + @checks + firma Ed25519 v2", sigOk1 && mounts === 1, {
    ms: +(performance.now() - t1).toFixed(3),
    mounts,
    hasValidationCheck: JSON.stringify(env1).includes("[ERR_EMAIL] Correo requerido"),
});

// 2. Parche live manteniendo formulario a medio llenar sin remontar
const t2 = performance.now();
const mountedBefore = surface.mounted();
// Usuario escribe en su borrador local
mountedBefore.signals.draftNotes.value = "Lote Norte confirmado por operador";
renderOps = 0;
surface.apply({
    version: "1.0",
    updateDataModel: { surfaceId: "ops", path: "/forecast", value: "145 unidades (+20%)" },
});
const formSurvived = surface.mounted().signals.draftNotes.value === "Lote Norte confirmado por operador";
record(2, "Actualización live de agente preservando borrador del operador", formSurvived && mounts === 1 && renderOps === 1, {
    ms: +(performance.now() - t2).toFixed(3),
    mounts,
    renderOps,
    formSurvived,
});

// 3. Benchmark de escalado O(1) de updateDataModel en 100 / 1.000 / 10.000 campos
function benchModelScale(fieldCount) {
    const dataModel = { target: "init" };
    for (let i = 0; i < fieldCount; i++) dataModel[`f${i}`] = i;
    let mCount = 0;
    let ops = 0;
    const s = createA2uiSurface(`scale-${fieldCount}`, {
        mount: (m) => {
            mCount++;
            const rec = createReconciler({
                ir: m.document,
                signals: m.signals,
                handlers: m.handlers,
                emit: () => { ops++; },
            });
            return { destroy: () => rec.dispose() };
        },
    });
    s.apply({
        version: "1.0",
        createSurface: {
            surfaceId: `scale-${fieldCount}`,
            catalogId: A2UI_BASIC_CATALOG_V1,
            dataModel,
            components: [
                { id: "root", component: "Column", children: ["t"] },
                { id: "t", component: "Text", text: { "@path": "/target" } },
            ],
        },
    });
    // warm-up
    s.apply({ version: "1.0", updateDataModel: { surfaceId: `scale-${fieldCount}`, path: "/target", value: "w" } });
    const ITERS = 100;
    let totalMs = 0;
    let lastOps = 0;
    for (let i = 0; i < ITERS; i++) {
        ops = 0;
        const start = performance.now();
        s.apply({ version: "1.0", updateDataModel: { surfaceId: `scale-${fieldCount}`, path: "/target", value: `v${i}` } });
        totalMs += performance.now() - start;
        lastOps = ops;
    }
    s.destroy();
    return { avgMs: +(totalMs / ITERS).toFixed(4), mounts: mCount, ops: lastOps };
}
const scale100 = benchModelScale(100);
const scale1k = benchModelScale(1_000);
const scale10k = benchModelScale(10_000);
record(3, "Escalado O(1) updateDataModel (100 / 1.000 / 10.000 campos)", scale10k.mounts === 1 && scale10k.ops === 1 && scale10k.avgMs < 0.5, {
    fields100Ms: scale100.avgMs,
    fields1kMs: scale1k.avgMs,
    fields10kMs: scale10k.avgMs,
    mounts: scale10k.mounts,
    renderOps: scale10k.ops,
});

// 4. Pantalla interactiva con contador, emit y navegación verificada en simulador
const interactiveEnv = {
    sdui: SDUI_VERSION,
    seq: 2,
    docId: "ops-counter",
    aud: "com.elur.bench",
    signals: { count: 0 },
    doc: {
        root: {
            type: "column",
            id: "root",
            style: { padding: 16, gap: 12 },
            children: [
                { type: "text", id: "counter-label", text: { expr: { ref: "count" } } },
                {
                    type: "button",
                    id: "btn-inc",
                    text: "Asignar +1",
                    events: {
                        press: {
                            do: [
                                { set: "count", value: { add: [{ ref: "count" }, 1] } },
                                { emit: "contador.cambio", args: { delta: 1 } },
                                { nav: "/asignaciones" },
                            ],
                        },
                    },
                },
            ],
        },
    },
};
const t4 = performance.now();
const sim = simulateEnvelope(interactiveEnv, [{ kind: "press", nodeId: "btn-inc" }]);
record(4, "Simulación determinista (estado + emit + navegación)", sim.ok && sim.finalSignals.count === 1 && sim.emittedIntents.length === 1 && sim.navigatedTo[0] === "/asignaciones", {
    ms: +(performance.now() - t4).toFixed(3),
    finalCount: sim.finalSignals.count,
    emitted: sim.emittedIntents.map((e) => e.name),
    navigatedTo: sim.navigatedTo,
});

// 5. Round-trip eject → TypeScript → promote con verificación estructural + conductual
const t5 = performance.now();
const eq = checkEjectPromoteEquivalence(interactiveEnv, [{ kind: "press", nodeId: "btn-inc" }]);
record(5, "Round-trip eject → TS → promote con equivalencia conductual", eq.equivalent && eq.structuralEquivalent && eq.behavioralEquivalent, {
    ms: +(performance.now() - t5).toFixed(3),
    probesRun: eq.behavior.probesRun,
    structuralEquivalent: eq.structuralEquivalent,
    behavioralEquivalent: eq.behavioralEquivalent,
});

// 6. Detección pre-publish de regresión conductual silenciosa (apariencia idéntica)
const t6 = performance.now();
const regressedEnv = {
    ...interactiveEnv,
    seq: 3,
    doc: {
        root: {
            type: "column",
            id: "root",
            style: { padding: 16, gap: 12 },
            children: [
                { type: "text", id: "counter-label", text: { expr: { ref: "count" } } },
                {
                    type: "button",
                    id: "btn-inc",
                    text: "Asignar +1",
                    events: { press: { do: [{ nav: "/asignaciones" }] } },
                },
            ],
        },
    },
};
const behDiff = diffEnvelopes(interactiveEnv, regressedEnv);
const caughtSilentRegression = !behDiff.behavior.equivalent &&
    behDiff.behavior.regressions.some((r) => r.kind === "signal_regression") &&
    behDiff.behavior.regressions.some((r) => r.kind === "emit_lost");
record(6, "Regresión conductual silenciosa atrapada pre-publish (sdui_diff)", caughtSilentRegression, {
    ms: +(performance.now() - t6).toFixed(3),
    regressionsDetected: behDiff.behavior.regressions.length,
    summaries: behDiff.behavior.regressions.map((r) => r.summary),
});

// 7. Oráculo Yoga WASM real atrapando overflow pre-publish (390x844)
const t7 = performance.now();
const wasmPath = [
    resolve(import.meta.dir, "../native/layout-oracle/prebuilt/wasm/layout_oracle.wasm"),
    resolve(import.meta.dir, "../native/layout-oracle/prebuilt/wasm/yoga_oracle.wasm"),
].find((p) => existsSync(p)) ?? resolve(import.meta.dir, "../native/layout-oracle/prebuilt/wasm/layout_oracle.wasm");
const wasmBytes = readFileSync(wasmPath);
const wasmOracle = await createWasmOracle(wasmBytes);
const overflowEnv = {
    sdui: SDUI_VERSION,
    seq: 4,
    doc: {
        root: {
            type: "column",
            id: "root",
            style: { width: 390, height: 844 },
            children: [
                { type: "button", id: "wide-cta", text: "Guardar", style: { width: 600, height: 48 } },
            ],
        },
    },
};
const mountedOv = mountEnvelope(overflowEnv, {});
const vp = { w: 390, h: 844 };
const oracleIn = irToOracleInput(mountedOv.document.root, mountedOv.signals, vp);
const rects = wasmOracle.evalRects(oracleIn.lines.join("\n"));
const layoutDiags = [...layoutRules(oracleIn.nodes, rects, vp), ...a11yRules(oracleIn.nodes, rects)];
const caughtOverflow = layoutDiags.some((d) => d.rule === "sdui.layout.overflow");
record(7, "Overflow atrapado pre-publish con layout_oracle.wasm (Taffy, 0.0 px)", caughtOverflow, {
    ms: +(performance.now() - t7).toFixed(3),
    diagnostics: layoutDiags.map((d) => d.rule),
});

// 8. Resiliencia offline: outbox de acciones tras caída de red + flush al reconectar
const t8 = performance.now();
const delivered = [];
let online = false;
const memKvMap = new Map();
const memKv = {
    get: async (k) => memKvMap.get(k) ?? null,
    set: async (k, v) => { memKvMap.set(k, v); },
    del: async (k) => { memKvMap.delete(k); },
};
const outbox = createActionOutbox(memKv);
await outbox.enqueue({ surfaceId: "ops", action: "contador.cambio", payload: { count: 1 } });
await outbox.flush(async (item) => {
    if (!online) return false;
    delivered.push(item);
    return true;
});
const queuedOffline = (await outbox.peekAll()).length === 1;
online = true;
const flushRes = await outbox.flush(async (item) => {
    if (!online) return false;
    delivered.push(item);
    return true;
});
const flushedOnReconnect = flushRes.remaining === 0 && delivered.length === 1;
record(8, "Outbox de acciones sobrevive desconexión y sincroniza al reconectar", queuedOffline && flushedOnReconnect, {
    ms: +(performance.now() - t8).toFixed(3),
    delivered: delivered.length,
});

// 9. Seguridad fail-closed: rechazo de anti-replay rollback (seq <= floor) y firma alterada
const t9 = performance.now();
const benchProfile = profileFromRuntime({ platform: "web" });
const serveMock = (env) => async () => ({
    status: 200,
    headers: {},
    body: JSON.stringify({ mode: "live", envelope: env }),
});
const benchPolicy = {
    requireSig: true,
    trustedSigners: { "bench-key": signer.publicKey() },
    expectedAud: "com.elur.bench",
    lastSeq: 5,
};
const tampered = { ...signed1, seq: 999 };
let tamperedRejected = false;
try {
    await fetchServed({
        url: "http://bench.local",
        doc: "ops",
        profile: benchProfile,
        transport: serveMock(tampered),
        verify: verifyEd,
        policy: benchPolicy,
    });
} catch (err) {
    tamperedRejected = Array.isArray(err?.diagnostics) &&
        err.diagnostics.some((d) => d.rule === "sdui.sig.invalid");
}
let rollbackRejected = false;
try {
    await fetchServed({
        url: "http://bench.local",
        doc: "ops",
        profile: benchProfile,
        transport: serveMock(signed1),
        verify: verifyEd,
        policy: benchPolicy,
    });
} catch (err) {
    rollbackRejected = Array.isArray(err?.diagnostics) &&
        err.diagnostics.some((d) => d.rule === "sdui.env.rollback");
}
record(9, "Defensa criptográfica fail-closed (tamper + anti-replay rollback)", tamperedRejected && rollbackRejected, {
    ms: +(performance.now() - t9).toFixed(3),
    tamperedRejected,
    rollbackRejected,
});

// 10. Publicación final válida verificada extremo a extremo bajo SduiPolicy
const t10 = performance.now();
const finalSigned = await signEnv({ ...interactiveEnv, sdui: 2, seq: 6 });
const finalServed = await fetchServed({
    url: "http://bench.local",
    doc: "ops-counter",
    profile: benchProfile,
    transport: serveMock(finalSigned),
    verify: verifyEd,
    policy: benchPolicy,
});
record(10, "Publicación final v2 firmada y validada sobre floor seq=5", finalServed.mode === "live" && finalServed.envelope?.seq === 6, {
    ms: +(performance.now() - t10).toFixed(3),
    seq: finalServed.envelope?.seq,
});

// 11. Ejecución real del TypeScript exportado con `ui` + reconciliador:
// 0 disparos al montar, exactamente 1 disparo tras gesto real del usuario.
const t11 = performance.now();
const strippedTs = eq.code
    .replace(/^import\s+\{[^}]+\}\s+from\s+"@elurjs\/universal";\s*$/m, "")
    .replace(/\bexport\s+(?=(?:function|const|interface|type)\b)/g, "");
const compiledJs = transformSync(strippedTs, { loader: "ts", target: "es2022" }).code;
const ejectedFactory = new Function(
    "signal", "ui", "elurMachine", "elurExpr",
    `${compiledJs}\nreturn ops_counter;`,
);
const EjectedComp = ejectedFactory(signal, ui, elurMachine, elurExpr);
const ejectedEmits = [];
const ejectedNavs = [];
const ejectedInst = EjectedComp({
    onEmit: (name, args) => ejectedEmits.push({ name, args }),
    onNav: (to) => ejectedNavs.push(to),
});
const ejectedRec = createReconciler({
    ir: ejectedInst.view.document,
    signals: ejectedInst.view.signals,
    handlers: ejectedInst.view.handlers,
    emit: () => {},
});
const mountZeroEffects = ejectedInst.signals.count.value === 0 &&
    ejectedEmits.length === 0 &&
    ejectedNavs.length === 0;
const findPressHandler = (node) => {
    if (!node || typeof node !== "object") return null;
    if (node.id === "btn-inc" && node.events?.press?.handler) return node.events.press.handler;
    for (const c of node.children ?? []) {
        const found = findPressHandler(c);
        if (found) return found;
    }
    return null;
};
const pressH = findPressHandler(ejectedInst.view.document.root);
if (pressH && ejectedInst.view.handlers[pressH]) {
    ejectedInst.view.handlers[pressH]({ type: "press", data: {} });
}
const gestureExactOnce = ejectedInst.signals.count.value === 1 &&
    ejectedEmits.length === 1 &&
    ejectedEmits[0].name === "contador.cambio" &&
    ejectedNavs.length === 1 &&
    ejectedNavs[0] === "/asignaciones";
ejectedRec.dispose();
record(11, "Ejecución real del TS exportado con `ui` (0 al montar, 1 tras gesto)", mountZeroEffects && gestureExactOnce, {
    ms: +(performance.now() - t11).toFixed(3),
    mountZeroEffects,
    gestureExactOnce,
});

// 12. Formulario con transición condicionada (`cond` + `do`) verificado
// en los 3 carriles (borrador incompleto y borrador listo).
const t12 = performance.now();
const guardedFormEnv = {
    sdui: SDUI_VERSION,
    seq: 7,
    docId: "ops-form",
    aud: "com.elur.bench",
    signals: { ready: false },
    doc: {
        machines: {
            paso: {
                initial: "borrador",
                states: {
                    borrador: {
                        on: {
                            continuar: {
                                target: "resumen",
                                cond: { ref: "ready" },
                                do: [{ emit: "resumen.abierto", args: { origen: "bench" } }],
                            },
                        },
                    },
                    resumen: {},
                },
            },
        },
        root: {
            type: "column",
            id: "root",
            children: [
                { type: "text", id: "estado", text: { expr: { ref: "paso" } } },
                {
                    type: "button",
                    id: "btn-next",
                    text: "Continuar",
                    events: { press: { do: [{ send: { machine: "paso", event: "continuar" } }] } },
                },
            ],
        },
    },
};
const eqGuard = checkEjectPromoteEquivalence(guardedFormEnv, [
    { kind: "press", nodeId: "btn-next" },
]);
record(12, "Formulario con guarda `cond` + `do` verificado en 3 carriles (2 ramas)", eqGuard.equivalent && eqGuard.ejectedRuntimeEquivalent && eqGuard.scenariosRun === 2, {
    ms: +(performance.now() - t12).toFixed(3),
    scenariosRun: eqGuard.scenariosRun,
    ejectedRuntimeEquivalent: eqGuard.ejectedRuntimeEquivalent,
});

// ─── 13. Actualización estructural `updateComponents` preserva borrador, foco y selección ───
const t13 = performance.now();
let focusState = { focusedNodeId: "nota-input", selectionStart: 12, selectionEnd: 18, scrollOffsets: { main: 140 } };
let restoredState = null;
const structSurface = createA2uiSurface("struct-form", {
    mount: () => ({
        captureState: () => ({ ...focusState }),
        restoreState: (st) => { restoredState = st; },
    }),
});
structSurface.apply({
    version: "v0.9",
    createSurface: { surfaceId: "struct-form", catalogId: "basic" },
});
structSurface.apply({
    version: "v0.9",
    updateDataModel: { surfaceId: "struct-form", path: "/", value: { nota: "inicial", alerta: "OK" } },
});
structSurface.apply({
    version: "v0.9",
    updateComponents: {
        surfaceId: "struct-form",
        components: [
            { id: "root", component: "Column", children: ["alerta-txt", "nota-input"] },
            { id: "alerta-txt", component: "Text", text: { path: "/alerta" } },
            { id: "nota-input", component: "TextField", value: { path: "/nota" } },
        ],
    },
});
// El operador escribe un borrador local en la signal viva sin pulsar enviar todavía.
const notaSigName = a2uiSignalName("/nota");
structSurface.mounted().signals[notaSigName].value = "Borrador en curso — turno noche";
// El agente reorganiza estructuralmente la pantalla (añade un banner y reordena).
structSurface.apply({
    version: "v0.9",
    updateComponents: {
        surfaceId: "struct-form",
        components: [
            { id: "root", component: "Column", children: ["banner-nuevo", "nota-input", "alerta-txt"] },
            { id: "banner-nuevo", component: "Text", text: "Aviso operativo en vivo" },
            { id: "alerta-txt", component: "Text", text: { path: "/alerta" } },
            { id: "nota-input", component: "TextField", value: { path: "/nota" } },
        ],
    },
});
const draftPreserved = structSurface.mounted()?.signals[notaSigName]?.value === "Borrador en curso — turno noche";
const focusPreserved = restoredState?.focusedNodeId === "nota-input"
    && restoredState?.selectionStart === 12
    && restoredState?.selectionEnd === 18
    && restoredState?.scrollOffsets?.main === 140;
structSurface.destroy();
record(13, "Reorganización estructural `updateComponents` preserva borrador, foco y selección", draftPreserved && focusPreserved, {
    ms: +(performance.now() - t13).toFixed(3),
    draftPreserved,
    focusPreserved,
});

surface.destroy();

const passed = steps.filter((s) => s.ok).length;
const report = {
    benchmark: "elur-sdui-iterative-maintenance-v1",
    version: "0.4.4",
    passed,
    total: steps.length,
    allPassed: passed === steps.length,
    o1ScalingMs: {
        fields100: scale100.avgMs,
        fields1k: scale1k.avgMs,
        fields10k: scale10k.avgMs,
    },
    steps,
};

if (jsonMode) {
    console.log(JSON.stringify(report, null, 2));
} else {
    console.log(`\nElur Universal — Iterative Maintenance Benchmark (${passed}/${steps.length} PASS)\n`);
    console.log("| # | Escenario | Estado | Detalle clave |");
    console.log("| --- | --- | --- | --- |");
    for (const s of steps) {
        const detail = s.id === 3
            ? `100=${s.fields100Ms}ms · 1k=${s.fields1kMs}ms · 10k=${s.fields10kMs}ms (1 mount, 1 op)`
            : s.id === 6
                ? `${s.regressionsDetected} regresiones atrapadas pre-publish`
                : s.id === 7
                    ? `reglas: ${s.diagnostics.join(", ")}`
                    : `${s.ms}ms`;
        console.log(`| ${s.id} | ${s.name} | ${s.ok ? "PASS" : "FAIL"} | ${detail} |`);
    }
    console.log("");
}

if (!report.allPassed) process.exit(1);
