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
        // ABI v7 (ADR-0057): reset-node — opcode 23 + i32 id.
        { op: "reset-node", id: 4 },
        // ABI v5 (ADR-0050): update-style tipado — count + entradas
        // [str16 key · u8 tag · f64|str16|∅], sin JSON embebido.
        {
            op: "update-style", id: 3,
            style: { gap: 12, flexDirection: "row", rotate: null },
        },
        // ABI v8 (ADR-0060): list-update — opcode 21 + i32 id +
        // str16 key + str32 fieldsJson + str32 removedJson.
        {
            op: "list-update", id: 9, key: "k0",
            fields: { a: 2 }, removed: ["b"],
        },
    ],
});

var bytes = new Uint8Array(buf);
// Header ABI v11 (ADR-0015/0032/0034/0050/0054/0057/0060/0120/0165): 'E','L' + abiVersion + flags + frame + count
assert(bytes[0] === 0x45 && bytes[1] === 0x4c, "magic EL");
assert(bytes[2] === 11, "abiVersion=11 (ADR-0165)");
assert(bytes[3] === 0, "flags=0");
assert(bytes[4] === 0 && bytes[7] === 7, "frame=7 BE");
assert(bytes[11] === 9, "opCount=9");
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
// insert-child 40..52 (13B), attach-event 53..70 (18B: +u8 class
// ADR-0034 +u8 payload-flag ADR-0054), nav-push 71..109
// (39B: opcode+shell6+entry9+trans1+depth2+navV1+n1+stack18).
assert(bytes[69] === 0, "attach-event class=discrete(0)");
assert(bytes[70] === 0, "attach-event payload-flag=ausente");
var NP = 71;
assert(bytes[NP] === 11, "op4=nav-push");
assert(bytes[NP + 1] === 0 && bytes[NP + 2] === 4, "nav shellLen=4");
assert(bytes[NP + 7] === 0 && bytes[NP + 8] === 7, "nav entryLen=7");
assert(bytes[NP + 16] === 0, "transition=system(0)");
// ADR-0032: tramo autoritativo — u16 depth=2 · u8 navV=1 · u8 n=2 · str16 ids
assert(bytes[NP + 17] === 0 && bytes[NP + 18] === 2, "nav depth=2");
assert(bytes[NP + 19] === 1, "nav navV=1");
assert(bytes[NP + 20] === 2, "nav stack n=2");
assert(bytes[NP + 21] === 0 && bytes[NP + 22] === 7, "nav stack[0] len=7");

// delete-node: opcode 8 + i32 9 — tras nav-push (110..114), antes del reset
assert(bytes[110] === 8, "op5=delete-node");
assert(bytes[114] === 9, "op5.id=9");

// reset-node (ABI v7): opcode 23 + i32 4 — 115..119
assert(bytes[115] === 23, "op6=reset-node");
assert(bytes[119] === 4, "op6.id=4");

// update-style tipado (ABI v5): opcode 3 + id 3 + count 3 +
//   "gap"·tag0·f64(12) + "flexDirection"·tag1·"row" + "rotate"·tag2
var SP = 120;
assert(bytes[SP] === 3, "op6=update-style");
assert(bytes[SP + 4] === 3, "style.id=3");
assert(bytes[SP + 8] === 3, "style count=3");
// entry0: str16 "gap" (2+3B) + tag 0 + f64(12.0)
assert(bytes[SP + 9] === 0 && bytes[SP + 10] === 3, "e0 keyLen=3");
assert(bytes[SP + 14] === 0, "e0 tag=num");
// f64(12) = 0x4028000000000000 → byte alto 0x40, segundo 0x28
assert(bytes[SP + 15] === 0x40 && bytes[SP + 16] === 0x28, "e0 f64=12.0 BE");
// entry1 (SP+23): str16 "flexDirection" (13B) + tag 1 + str16 "row"
var E1 = SP + 23;
assert(bytes[E1 + 1] === 13, "e1 keyLen=13");
assert(bytes[E1 + 15] === 1, "e1 tag=str");
assert(bytes[E1 + 17] === 3, "e1 valLen=3");
// entry2 (E1+21): str16 "rotate" (6B) + tag 2 (sin payload)
// (entry1 = 2+13+1+2+3 = 21B)
var E2 = E1 + 21;
assert(bytes[E2 + 1] === 6, "e2 keyLen=6");
assert(bytes[E2 + 8] === 2, "e2 tag=null");

// list-update (ABI v8): opcode 21 · i32 id=9 · str16 "k0" ·
// str32 '{"a":2}' (7B) · str32 '["b"]' (5B) — inicia en E2+9 = 173
var LU = E2 + 9;
assert(bytes[LU] === 21, "op7=list-update");
assert(bytes[LU + 4] === 9, "lu.id=9");
assert(bytes[LU + 5] === 0 && bytes[LU + 6] === 2, "lu keyLen=2");
assert(bytes[LU + 7] === 107 && bytes[LU + 8] === 48, "lu key='k0'");
assert(bytes[LU + 12] === 7, "lu fieldsLen=7");
assert(bytes[LU + 23] === 5, "lu removedLen=5");
assert(bytes.length === LU + 29, "consumo exacto del frame");

console.log("PARITY-END transport-encode passed=" + passed + " failed=" + failed);
if (failed > 0) { throw new Error("parity failed"); }
