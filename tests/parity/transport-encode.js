// test-transport-encode-quickjs.js
// Paridad del encoder binario ABI v1 bajo QuickJS-ng — DOM-free real:
// encodeDisplayList produce ArrayBuffer sin TextEncoder/DataView en el
// path principal (utf8 manual + shifts).

var passed = 0;
var failed = 0;
function assert(cond, msg) {
    if (cond) { passed++; } else { failed++; console.log("FAIL: " + msg); }
}

var buf = encodeDisplayList({
    frame: 7,
    ops: [
        { op: "create-node", id: 1, type: "column" },
        { op: "update-text", id: 5, value: "Héllo" },
        { op: "insert-child", parentId: 1, childId: 2, index: 0 },
        { op: "attach-event", id: 2, event: "press", handler: "h3" },
        {
            op: "nav-push", shellId: "main", entryId: "entry-2",
            depth: 2, v: 1, stack: ["entry-1", "entry-2"]
        },
        { op: "delete-node", id: 9 },
    ],
});

var bytes = new Uint8Array(buf);
// Header ABI v4 (ADR-0015/0032/0034): 'E','L' + abiVersion(4) + flags + frame + count
assert(bytes[0] === 0x45 && bytes[1] === 0x4c, "magic EL");
assert(bytes[2] === 4, "abiVersion=4");
assert(bytes[3] === 0, "flags=0");
assert(bytes[4] === 0 && bytes[7] === 7, "frame=7 BE");
assert(bytes[11] === 6, "opCount=6");
// primer op: opcode 1 (create-node) + id i32=1 + len u16=6 + "column"
assert(bytes[12] === 1, "op0=create-node");
assert(bytes[16] === 1, "op0.id=1");
assert(bytes[17] === 0 && bytes[18] === 6, "op0.typeLen=6");
var type = "";
for (var i = 0; i < 6; i++) type += String.fromCharCode(bytes[19 + i]);
assert(type === "column", "op0.type=column");

// update-text: 'Héllo' → utf8 len 6 (é = 2 bytes)
// pos 25: opcode 2 + id i32=5 + len i32=6 + bytes
assert(bytes[25] === 2, "op1=update-text");
assert(bytes[29] === 5, "op1.id=5");
assert(bytes[33] === 6, "op1.valueLen=6 (utf8)");

// Offsets: create-node 12..24 (13B), update-text 25..39 (15B),
// insert-child 40..52 (13B), attach-event 53..69 (17B: +u8 class,
// ADR-0034), nav-push 70..108
// (39B: opcode+shell6+entry9+trans1+depth2+navV1+n1+stack18).
assert(bytes[69] === 0, "attach-event class=discrete(0)");
var NP = 70;
assert(bytes[NP] === 11, "op4=nav-push");
assert(bytes[NP + 1] === 0 && bytes[NP + 2] === 4, "nav shellLen=4");
assert(bytes[NP + 7] === 0 && bytes[NP + 8] === 7, "nav entryLen=7");
assert(bytes[NP + 16] === 0, "transition=system(0)");
// ADR-0032: tramo autoritativo — u16 depth=2 · u8 navV=1 · u8 n=2 · str16 ids
assert(bytes[NP + 17] === 0 && bytes[NP + 18] === 2, "nav depth=2");
assert(bytes[NP + 19] === 1, "nav navV=1");
assert(bytes[NP + 20] === 2, "nav stack n=2");
assert(bytes[NP + 21] === 0 && bytes[NP + 22] === 7, "nav stack[0] len=7");

// delete-node último: opcode 8 + i32 9
var last5 = bytes.length - 5;
assert(bytes[last5] === 8, "op5=delete-node");
assert(bytes[last5 + 4] === 9, "op5.id=9");

console.log("[parity] transport-encode: " + passed + " passed, " + failed + " failed");
if (failed > 0) { throw new Error("parity failed"); }
