// tests/device/enc-parity.ts — verificación P1-ENC on-device.
// Compara ElurBridge.encodeOps (nativo C++) contra encodeDisplayList (JS)
// byte a byte, en todos los opcodes del ABI v2. Corre al evaluarse el
// bundle (am start -e engine hermes -e appAsset elurEncParity.js).
// Resultado en logcat: "ENC-PARITY PASS bytes=N" / "ENC-PARITY FAIL …".

import { encodeDisplayList } from "../../src/transport/format";
import type { DisplayOp } from "../../src/transport/format";

declare const ElurBridge: { encodeOps?(frame: number, ops: DisplayOp[]): ArrayBuffer };

const OPS: DisplayOp[] = [
    { op: "create-node", id: 1, type: "column" },
    { op: "create-node", id: 2, type: "text" },
    { op: "update-text", id: 2, value: "Tárea — acción 你好 🚀" },
    { op: "update-style", id: 1, style: { flexDirection: "row", padding: 12, backgroundColor: "#e0e0e0" } },
    { op: "update-props", id: 2, changedProps: { placeholder: "Escribe…", maxLength: 80, disabled: false } },
    { op: "insert-child", parentId: 1, childId: 2, index: 0 },
    { op: "remove-child", parentId: 1, childId: 2 },
    { op: "move-child", parentId: 1, childId: 2, index: 3 },
    { op: "attach-event", id: 2, event: "press", handler: "h:42" },
    // ADR-0034 (ABI v4): u8 class — continuous=1 ejercita el byte nuevo.
    { op: "attach-event", id: 3, event: "scroll", handler: "h:7", class: "continuous" },
    { op: "detach-event", id: 2, event: "press" },
    {
        op: "nav-push", shellId: "main", entryId: "e:7", transition: { kind: "system" },
        depth: 3, v: 1, stack: ["e:5", "e:6", "e:7"]
    },
    {
        op: "nav-pop", shellId: "main", entryId: "e:6", transition: { kind: "none" },
        depth: 2, v: 1, stack: ["e:5", "e:6"]
    },
    {
        op: "nav-push", shellId: "s", entryId: "e", transition: { kind: "custom", name: "slide", duration: 250 },
        depth: 1, v: 1, stack: ["e"]
    },
    {
        op: "nav-replace", shellId: "main", fromId: "e:7", toId: "e:8",
        depth: 2, v: 1, stack: ["e:5", "e:8"]
    },
    { op: "create-platform-view", id: 9, module: "web", view: "webview", props: { url: "https://x.es", cache: true } },
    { op: "update-platform-view-props", id: 9, changedProps: { url: "about:blank" } },
    { op: "set-platform-view-visible", id: 9, visible: true },
    { op: "set-platform-view-visible", id: 9, visible: false },
    { op: "layout", id: 2, x: 1.5, y: -0.25, w: 100.125, h: 0 },
    // ABI v6-v8 (ADR-0054/0057/0060) — ops de lista nativa + reset-node:
    // cobertura on-device del vocabulario completo (U15).
    { op: "reset-node", id: 2 },
    {
        op: "set-list-template", id: 5, rowHeight: 96,
        template: {
            type: "row",
            style: { height: { kind: "const", value: 96 } },
            children: [
                { type: "text", props: { text: { kind: "signal", signal: "title" } } },
            ],
        },
    },
    {
        op: "set-list-items", id: 5,
        items: [
            { key: "k0", fields: { title: "Café ☕", likes: 3 } },
            { key: "k9", fields: { title: "你好 🚀" } },
        ],
    },
    {
        op: "list-splice", id: 5, index: 1, removeCount: 1,
        items: [{ key: "kn", fields: { title: "nuevo — ñ" } }],
    },
    { op: "list-splice", id: 5, index: 0, removeCount: 2 },
    { op: "list-update", id: 5, key: "k0", fields: { likes: 4 }, removed: ["img"] },
    { op: "list-update", id: 5, key: "k9", fields: { likes: 1 } },
    { op: "list-move", id: 5, from: 0, to: 2 },
    {
        op: "batch-update",
        ops: [
            { op: "create-node", id: 3, type: "button" },
            // U15: batch ANIDADO — el opCount del header cuenta hojas
            // recursivas; contarlo por largo inmediato desalinea el
            // stream (bug countOps nativo).
            {
                op: "batch-update",
                ops: [
                    { op: "update-text", id: 3, value: "anidado" },
                    { op: "delete-node", id: 3 },
                ],
            },
        ],
    },
    { op: "delete-node", id: 1 },
];

function hex(v: number): string {
    return "0x" + (v & 0xff).toString(16).padStart(2, "0");
}

const jsBytes = new Uint8Array(encodeDisplayList({ frame: 7, ops: OPS }));

const nativeAb = ElurBridge.encodeOps?.(7, OPS);
if (!nativeAb) {
    console.log("ENC-PARITY SKIP — ElurBridge.encodeOps no expuesto");
} else {
    const nativeBytes = new Uint8Array(nativeAb);
    let mismatch = -1;
    const n = Math.max(jsBytes.length, nativeBytes.length);
    for (let i = 0; i < n; i++) {
        if (jsBytes[i] !== nativeBytes[i]) { mismatch = i; break; }
    }
    if (mismatch === -1 && jsBytes.length === nativeBytes.length) {
        console.log(`ENC-PARITY PASS bytes=${jsBytes.length} ops=${OPS.length}`);
    } else {
        console.log(
            `ENC-PARITY FAIL len(js=${jsBytes.length},native=${nativeBytes.length}) ` +
            (mismatch >= 0
                ? `at ${mismatch}: js=${hex(jsBytes[mismatch] ?? -1)} native=${hex(nativeBytes[mismatch] ?? -1)}`
                : "length mismatch"),
        );
    }

    // Perf: 500 encodes del set canónico en cada implementación
    const iters = 500;
    let t0 = Date.now();
    for (let i = 0; i < iters; i++) encodeDisplayList({ frame: i, ops: OPS });
    const jsMs = Date.now() - t0;
    t0 = Date.now();
    for (let i = 0; i < iters; i++) ElurBridge.encodeOps!(i, OPS);
    const nativeMs = Date.now() - t0;
    console.log(
        `[enc-perf] ${iters}× ${OPS.length} ops — js=${jsMs}ms native=${nativeMs}ms ` +
        `(${jsMs > 0 ? (jsMs / Math.max(nativeMs, 1)).toFixed(2) : "?"}x)`,
    );
}
