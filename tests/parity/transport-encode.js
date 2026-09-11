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
        { op: "nav-push", shellId: "main", entryId: "entry-2" },
        { op: "delete-node", id: 9 },
    ],
});

var bytes = new Uint8Array(buf);
// Header ABI v1 congelado: i32 frame + i32 opCount (8B, sin magic)
assert(bytes[0] === 0 && bytes[3] === 7, "frame=7 BE");
assert(bytes[7] === 6, "opCount=6");
// primer op: opcode 1 (create-node) + id i32=1 + len u16=6 + "column"
assert(bytes[8] === 1, "op0=create-node");
assert(bytes[12] === 1, "op0.id=1");
assert(bytes[13] === 0 && bytes[14] === 6, "op0.typeLen=6");
var type = "";
for (var i = 0; i < 6; i++) type += String.fromCharCode(bytes[15 + i]);
assert(type === "column", "op0.type=column");

// update-text: 'Héllo' → utf8 len 6 (é = 2 bytes)
// pos 21: opcode 2 + id i32=5 + len i32=6 + bytes
assert(bytes[21] === 2, "op1=update-text");
assert(bytes[25] === 5, "op1.id=5");
assert(bytes[29] === 6, "op1.valueLen=6 (utf8)");

// Offsets: create-node 8..20 (13B), update-text 21..35 (15B),
// insert-child 36..48 (13B), attach-event 49..64 (16B), nav-push 65..81.
var NP = 65;
assert(bytes[NP] === 11, "op4=nav-push");
assert(bytes[NP + 1] === 0 && bytes[NP + 2] === 4, "nav shellLen=4");
assert(bytes[NP + 7] === 0 && bytes[NP + 8] === 7, "nav entryLen=7");
assert(bytes[NP + 16] === 0, "transition=system(0)");

// delete-node último: opcode 8 + i32 9
var last5 = bytes.length - 5;
assert(bytes[last5] === 8, "op5=delete-node");
assert(bytes[last5 + 4] === 9, "op5.id=9");

console.log("[parity] transport-encode: " + passed + " passed, " + failed + " failed");
if (failed > 0) { throw new Error("parity failed"); }
