// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { signal } from "@elurjs/core/signals";
import { ui } from "../../src/ir/ui";
import { IR_VERSION } from "../../src/ir/schema";
import { createReconciler } from "../../src/reconciler/reconciler";
import { renderIR } from "../../src/backends/web";
import type { DisplayOp } from "../../src/transport/format";

describe("platform-view", () => {
    it("reconciler emite create-platform-view con module/view y sin filtrarlos como props", () => {
        const ops: DisplayOp[] = [];
        const { document: doc, signals } = ui`
            <column><platform-view module="web" view="webview" url=${"data:text/html,x"} /></column>
        `;
        createReconciler({ ir: doc, signals, emit: (o) => ops.push(o) });

        const create = ops.find((o) => o.op === "create-platform-view") as any;
        expect(create).toBeDefined();
        expect(create.module).toBe("web");
        expect(create.view).toBe("webview");
        // url viaja en props del create (estática)
        expect(create.props.url).toBe("data:text/html,x");
        // module/view NO deben aparecer como props del view
        expect(create.props.module).toBeUndefined();
        // y no debe haber update-props con module/view
        const up = ops.find((o) => o.op === "update-platform-view-props") as any;
        expect(up?.changedProps?.module).toBeUndefined();
    });

    it("binding reactivo en platform-view emite update-platform-view-props", async () => {
        const url = signal("data:text/html,a");
        const ops: DisplayOp[] = [];
        const { document: doc, signals } = ui`
            <column><platform-view module="web" view="webview" url=${url} /></column>
        `;
        createReconciler({ ir: doc, signals, emit: (o) => ops.push(o) });
        ops.length = 0;
        url.value = "data:text/html,b";
        const upd = ops.find((o) => o.op === "update-platform-view-props") as any;
        expect(upd).toBeDefined();
        expect(upd.changedProps.url).toBe("data:text/html,b");
    });

    it("IR con module/view canónicos (top-level) produce selectores correctos (F12)", () => {
        // El schema declara node.module/node.view; un IR manual válido
        // con los campos canónicos no debe producir module:""/view:"".
        const ops: DisplayOp[] = [];
        createReconciler({
            ir: {
                irVersion: IR_VERSION,
                root: {
                    type: "column",
                    children: [{
                        type: "platform-view",
                        module: "elur.camera",
                        view: "preview",
                        props: { lens: "wide" },
                    }],
                },
            },
            signals: {},
            emit: (o) => ops.push(o),
        });

        const create = ops.find((o) => o.op === "create-platform-view") as any;
        expect(create).toBeDefined();
        expect(create.module).toBe("elur.camera");
        expect(create.view).toBe("preview");
        expect(create.props.lens).toBe("wide");
        expect(create.props.module).toBeUndefined();
    });

    it("web: web:webview → iframe con src", () => {
        const container = document.createElement("div");
        const { document: doc, signals, handlers } = ui`
            <column><platform-view module="web" view="webview" url=${"data:text/html,x"} /></column>
        `;
        renderIR({ container, ir: doc, signals, handlers });
        const f = container.querySelector("iframe");
        expect(f).toBeTruthy();
        expect(f!.src).toContain("data:text/html");
        expect(f!.getAttribute("data-elur-type")).toBe("platform-view:web/webview");
    });
});
