// Paridad del paquete @elurjs/kv (ADR-0076/0079) bajo QuickJS-ng/Hermes —
// packages/kv/src es DOM-free: def + createKvStore (delgado sobre
// HostObjectHandle, §7.4). La impl sintética replica el wire del binding
// Android: "store/create" → {handleId, props}, "store/<m>" con handleId
// en args, evento "changed" con {handleId,key,value}.

var passed = 0;
var failed = 0;
function assert(cond, msg) {
    if (cond) { passed++; } else { failed++; console.log("FAIL: " + msg); }
}

// Impl wire-fiel a ElurKvModule: backing Map, handles h-N, changed por
// set/del, release por "release" global, claves aisladas por store.
var kvEmit = null;
var kvData = {};
var kvSessions = 0;
var kvNextId = 0;
var kvLive = {};
var kvImpl = {
    name: "kv",
    attach: function (emit) { kvEmit = emit; },
    onEventSubscription: function () { },
    onSessionEnd: function () { kvSessions++; kvLive = {}; kvData = {}; },
    onCancel: function () { },
    onCommand: function (_id, command, argsJson, reply) {
        var a = argsJson ? JSON.parse(argsJson) : {};
        var hid = a.handleId;
        var die = function () { reply.err("handle_invalid", hid); };
        if (command === "store/create") {
            var id = "h-" + (++kvNextId);
            kvLive[id] = {};
            reply.ok(JSON.stringify({ handleId: id, backend: "memory" }));
        } else if (command === "release") {
            if (!kvLive[hid]) return die();
            delete kvLive[hid];
            reply.ok("{}");
        } else if (command === "store/set") {
            if (!kvLive[hid]) return die();
            kvLive[hid][a.key] = a.value;
            kvEmit("changed", JSON.stringify({ handleId: hid, key: a.key, value: a.value }));
            reply.ok("{}");
        } else if (command === "store/get") {
            if (!kvLive[hid]) return die();
            var v = kvLive[hid][a.key];
            reply.ok(JSON.stringify({ value: v === undefined ? null : v }));
        } else if (command === "store/del") {
            if (!kvLive[hid]) return die();
            delete kvLive[hid][a.key];
            kvEmit("changed", JSON.stringify({ handleId: hid, key: a.key, value: null }));
            reply.ok("{}");
        } else if (command === "store/keys") {
            if (!kvLive[hid]) return die();
            var ks = [];
            for (var k in kvLive[hid]) ks.push(k);
            reply.ok(JSON.stringify({ keys: ks }));
        } else {
            reply.err("unknown_command", command);
        }
    },
};

unregisterWebModule("kv");
registerWebModule(kvImpl);

var rt = createWebModuleRuntime();
rt.negotiate({ required: [kvModuleDef] }).then(function (neg) {
    assert(neg.ok === true, "negotiate kv requerido ok");
    var entry = neg.handles["kv"];
    return createKvStore(entry);
}).then(function (store) {
    assert(store !== null, "createKvStore → store real");
    assert(store.backend === "memory", "props del create → backend");

    var seen = [];
    var off = store.onChanged(function (ev) { seen.push(ev.key + "=" + ev.value); });
    var second = null;
    return store.set("expenses", "[1,2]").then(function () {
        return store.get("expenses");
    }).then(function (v) {
        assert(v === "[1,2]", "set→get round-trip wire");
        return store.keys();
    }).then(function (ks) {
        assert(ks.length === 1 && ks[0] === "expenses", "keys lista la clave");
        return entry2();
        function entry2() { return null; }
    }).then(function () {
        // Segundo handle: eventos filtrados por handleId — set en otro
        // store no debe llegar a este listener (filtra el runtime).
        var neg2 = rt.negotiate({ optional: [kvModuleDef] });
        return neg2.then(function (n2) { return createKvStore(n2.handles["kv"]); });
    }).then(function (s2) {
        second = s2;
        return second.set("other", "x");
    }).then(function () {
        return store.get("other");
    }).then(function (v) {
        assert(v === null, "stores aislados por handle (get de otro → null)");
        off();
        return second.set("post", "y");
    }).then(function () {
        assert(seen.length === 1 && seen[0] === "expenses=[1,2]",
            "changed: solo del propio handleId y hasta off()");
        return store.del("expenses");
    }).then(function () {
        return store.release();
    }).then(function () {
        return store.release();
    }).then(function () {
        return second.release();
    }).then(function () {
        rt.reset();
        assert(kvSessions === 1, "session end → impl notificada");

        console.log("PARITY-END kv-module passed=" + passed + " failed=" + failed);
        if (failed > 0) throw new Error("parity failed");
    });
});
