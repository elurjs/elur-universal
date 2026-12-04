// tests/parity/sdui-fase3.js
// Paridad QuickJS-ng / Hermes: ADR-0233 (compileSduiSchema, createCatalogRegistry),
// ADR-0234 (renderWireframeSvg, simulateEnvelope, diffEnvelopes) y ADR-0235
// (createSurfaceHost, skeletonComponent, createSduiCacheStore, createActionOutbox,
// computeBackoffMs). DOM-free.

var passed = 0;
var failed = 0;

function assert(cond, msg) {
    if (cond) { passed++; } else { failed++; console.log("FAIL: " + msg); }
}

// 1. Constrained schema compiler
var gbnf = compileSduiSchema({ format: "gbnf", version: "1.0" });
assert(typeof gbnf === "string" && gbnf.indexOf("component-name ::=") >= 0, "gbnf generado");
var openai = compileSduiSchema({ format: "openai" });
assert(openai.type === "json_schema" && openai.json_schema.strict === true, "openai schema");

// 2. Custom catalog registry + hierarchy enforcement
var reg = createCatalogRegistry();
reg.registerComponent("https://demo.local/v1", {
    name: "CardBox",
    props: {},
    allowedChildren: ["Text"],
});
assert(reg.validateParentChild("https://demo.local/v1", "CardBox", "Text") === null,
    "allowedChildren ok");
assert(reg.validateParentChild("https://demo.local/v1", "CardBox", "Button").rule === "sdui.a2ui.hierarchy",
    "allowedChildren violation");

// 3. Wireframe SVG + simulateEnvelope + diffEnvelopes
var svg = renderWireframeSvg([
    { id: "r", type: "column", x: 0, y: 0, w: 390, h: 844, est: false },
    { id: "b", type: "button", text: "OK", x: 16, y: 16, w: 120, h: 44, est: true },
]);
assert(svg.indexOf("<svg") === 0 && svg.indexOf("OK") > 0, "wireframe SVG");

var simEnv = {
    sdui: 2,
    signals: { n: 0 },
    doc: {
        root: {
            type: "button",
            id: "btn",
            events: {
                press: {
                    do: [
                        { set: "n", value: { add: [{ ref: "n" }, 1] } },
                        { emit: "go" },
                    ],
                },
            },
            children: [{ type: "text", id: "t", text: "Go" }],
        },
    },
};
var sim = simulateEnvelope(simEnv, [{ kind: "press", nodeId: "btn" }]);
assert(sim.ok === true && sim.finalSignals.n === 1 && sim.emittedIntents[0].name === "go",
    "simulateEnvelope dry-run");

var diff = diffEnvelopes(simEnv, {
    sdui: 2,
    signals: { n: 0, extra: true },
    doc: { root: { type: "text", id: "only", text: "X" } },
});
assert(diff.addedNodes.indexOf("only") >= 0 && diff.addedSignals.indexOf("extra") >= 0,
    "diffEnvelopes delta");

// 4. Skeleton + backoff + offline cache + outbox
var sk = skeletonComponent({ id: "sk1", height: 60 });
assert(sk.pending === true && sk.style.minHeight === 60, "skeletonComponent");
assert(computeBackoffMs(1, 500, 15000) >= 1000, "computeBackoffMs");

var mem = {};
var kv = {
    get: function (k) { return Promise.resolve(k in mem ? mem[k] : null); },
    set: function (k, v) { mem[k] = v; return Promise.resolve(); },
    del: function (k) { delete mem[k]; return Promise.resolve(); },
    keys: function () { return Promise.resolve(Object.keys(mem)); },
};
var cache = createSduiCacheStore(kv);
var outbox = createActionOutbox(kv);

cache.saveEnvelope("home", { sdui: 2, notAfter: 2000, doc: { root: { type: "column" } } }, "H1", 1000)
    .then(function () { return cache.loadEnvelope("home", 1500); })
    .then(function (e) {
        assert(e !== null && e.frameHash === "H1", "offline cache válido dentro de notAfter");
        return cache.loadEnvelope("home", 2500);
    })
    .then(function (e) {
        assert(e === null, "offline cache expirado → null");
        return outbox.enqueue({
            version: 1, sessionId: "s", surfaceId: "home", frameHash: "H1",
            actionSeq: 1, nonce: "nonce-12345678", ts: 1000, kind: "a2ui.action",
        });
    })
    .then(function () {
        return outbox.flush(function () { return Promise.resolve(true); });
    })
    .then(function (r) {
        assert(r.sent === 1 && r.remaining === 0, "outbox FIFO flush");
        console.log("PARITY-END sdui-fase3 passed=" + passed + " failed=" + failed);
    });
