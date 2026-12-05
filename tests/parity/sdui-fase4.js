// tests/parity/sdui-fase4.js — paridad QuickJS-ng / Hermes para Fase 4
// (S7 Merkle/HPKE AAD/PQC shape, A8 eject/promote, E1 AG-UI/A2A, E2 OTel).

var passed = 0, failed = 0;
function check(name, cond) {
    if (cond) { passed++; }
    else { failed++; print("FAIL: " + name); }
}

var S = globalThis;

// 1. S7 — HPKE AAD + PQC shape + Merkle Transparency Log
var aad = S.hpkeAadForEnvelope({ aud: "com.app", docId: "home", seq: 1 });
check("hpkeAad domain prefix", aad.indexOf("elur.hpke.aad.v1\0") === 0);

var hybridEnv = {
    sdui: 2,
    seq: 1,
    doc: { root: { type: "text", text: "ok" } },
    sig: { alg: "ed25519+ml-dsa-65", key: "k1", sig: "s1", pqcKey: "pk1", pqcSig: "ps1" },
};
check("pqc hybrid shape ok", S.checkSigShape(hybridEnv, true).length === 0);
var badHybrid = {
    sdui: 2,
    seq: 1,
    doc: { root: { type: "text", text: "ok" } },
    sig: { alg: "ed25519+ml-dsa-65", key: "k1", sig: "s1" },
};
check("pqc hybrid missing pqc fields rejected", S.checkSigShape(badHybrid, true).length >= 2);

var log = S.createTransparencyLog();
for (var i = 0; i < 5; i++) {
    log.append({ ts: 1000 + i, kind: "a2ui", kid: "k", payloadHash: "h" + i });
}
var proof2 = log.inclusionProof(2);
check("merkle proof valid", proof2 !== null && S.verifyMerkleProof(proof2) === true);
check("merkle tampered rejected", S.verifyMerkleProof({
    index: proof2.index,
    size: proof2.size,
    leafHash: "0000000000000000000000000000000000000000000000000000000000000000",
    root: proof2.root,
    auditPath: proof2.auditPath,
}) === false);

// 2. A8 — eject + promote equivalence (structural + behavioral)
var env = {
    sdui: 2,
    seq: 1,
    docId: "home",
    signals: { msg: "Hola", count: 0 },
    doc: {
        root: {
            type: "column",
            id: "root",
            children: [
                { type: "text", id: "t1", text: { expr: { ref: "msg" } } },
                {
                    type: "button",
                    id: "inc",
                    text: "Sumar",
                    events: {
                        press: {
                            do: [
                                { set: "count", value: { add: [{ ref: "count" }, 1] } },
                                { emit: "contador.cambio", args: { delta: 1 } },
                            ],
                        },
                    },
                },
            ],
        },
    },
};
var eq = S.checkEjectPromoteEquivalence(env);
check("eject/promote equivalence", eq.equivalent === true && eq.behavioralEquivalent === true && eq.ejectedRuntimeEquivalent === true && eq.behavior.probesRun >= 1);
check("eject emits @press native ui syntax", eq.code.indexOf("@press=") !== -1 && eq.code.indexOf("on:press=") === -1);
var guardedEnv = {
    sdui: 2,
    seq: 1,
    docId: "formGuard",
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
                                do: [{ emit: "resumen.abierto", args: {} }],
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
                { type: "text", id: "st", text: { expr: { ref: "paso" } } },
                { type: "button", id: "next", text: "Continuar", events: { press: { do: [{ send: { machine: "paso", event: "continuar" } }] } } },
            ],
        },
    },
};
var eqGuard = S.checkEjectPromoteEquivalence(guardedEnv);
check("guarded cond+do 3-lane equivalence in QJS", eqGuard.equivalent === true && eqGuard.ejectedRuntimeEquivalent === true && eqGuard.scenariosRun === 2);
var m = S.elurMachine("flow", { initial: "idle", states: { idle: { on: { go: "done" } }, done: {} } });
check("elurMachine transitions", m.value === "idle" && m.send("go") === "done" && m.value === "done");
check("elurExpr evaluates concat", S.elurExpr({ concat: ["v=", { ref: "flow" }] }, { flow: m }) === "v=done");
var badProm = S.promoteUiSourceToEnvelope("while (true) {} const v = ui`<text>x</text>`;");
check("promote imperative rejected", badProm.ok === false);

// 3. E1 — AG-UI + A2A Agent Card
var agui = S.createAguiAdapter({ surfaceId: "bot" });
var m1 = agui.handleEvent({ type: "RUN_STARTED" });
var m2 = agui.handleEvent({ type: "TEXT_MESSAGE_CONTENT", messageId: "m1", delta: "Listo" });
check("agui creates surface + patches", m1.length >= 3 && m2.length === 1);
var card = S.buildA2aAgentCard({ name: "bot", url: "https://example.com" });
check("a2a card verified", S.verifyA2aAgentCardSupport(card).supported === true);

// 4. E2 — W3C traceparent + Telemetry
var tp = S.formatTraceparent("4bf92f3577b34da6a3ce929d0e0e4736", "00f067aa0ba902b7", true);
var child = S.createChildTraceparent(tp);
check("traceparent propagated", child.traceId === "4bf92f3577b34da6a3ce929d0e0e4736");
var tel = S.createSduiTelemetry({ enabled: true });
var sp = tel.startSpan("sdui.test", tp);
sp.end("ok");
tel.recordPublish("a2ui-patch");
check("telemetry spans + metrics", tel.exportSpans().length === 1 && tel.metrics().patchO1Count === 1);

print("PARITY-END sdui-fase4 passed=" + passed + " failed=" + failed);
if (failed > 0) throw new Error("sdui-fase4 parity failed: " + failed);
