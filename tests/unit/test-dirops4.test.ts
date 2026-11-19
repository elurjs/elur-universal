import { describe, it, expect } from "vitest";
import { ui } from "../../src/ir/ui";
import { createReconciler } from "../../src/reconciler/reconciler";
import { createIdMap, type DisplayOp } from "../../src/transport/format";

describe("dir", () => {
    it("dir viaja por update-props con el valor canónico", () => {
        const ops: DisplayOp[] = [];
        const app = ui`<row dir="rtl"><text>a</text><text>b</text></row>`;
        const rec = createReconciler({
            ir: app.document, signals: app.signals,
            emit: (op) => ops.push(op), idMap: createIdMap(), idPrefix: "t:", handlers: {},
        });
        const props = ops.filter(o => o.op === "update-props");
        expect(props.some(o => (o as any).changedProps.dir === "rtl")).toBe(true);
        rec.dispose();
    });
});
