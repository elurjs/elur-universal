// @vitest-environment jsdom
// ADR-0133 — ShellDef.chrome: "native" (default) materializa la barra
// de tabs del host; "none" conserva la semántica (stacks por tab,
// router.activeTab/setTab) pero la app dibuja su propio chrome.
import { describe, it, expect } from "vitest";
import { createWebApplier } from "../../src/backends/web";
import { createHtmlApplicator } from "../../src/ssr/html-applicator";
import type { DisplayOp } from "../../src/transport/format";

const tabs = [{ id: "home", label: "Inicio" }, { id: "cfg", label: "Ajustes" }];

function shellOps(chrome?: "native" | "none"): DisplayOp[] {
    const ops: DisplayOp[] = [
        { op: "create-node", id: 1, type: "shell" },
        { op: "insert-child", parentId: 0, childId: 1, index: 0 },
    ];
    const shell: Record<string, unknown> = { id: "main", kind: "tabs", tabs };
    if (chrome) shell.chrome = chrome;
    ops.push({ op: "update-props", id: 1, changedProps: { shell } });
    return ops;
}

describe("ADR-0133 — shell chrome:'none'", () => {
    it("web: kind:tabs sin chrome materializa <nav>", () => {
        const container = document.createElement("div");
        document.body.appendChild(container);
        const applier = createWebApplier(container, {});
        for (const op of shellOps()) applier.emit(op);
        applier.flush();
        expect(container.querySelector("nav")).not.toBeNull();
    });

    it("web: chrome:'none' no materializa la barra", () => {
        const container = document.createElement("div");
        document.body.appendChild(container);
        const applier = createWebApplier(container, {});
        for (const op of shellOps("none")) applier.emit(op);
        applier.flush();
        expect(container.querySelector("nav")).toBeNull();
    });

    it("SSR: idéntico — sin <nav> con chrome:'none'", () => {
        const app = createHtmlApplicator();
        for (const op of shellOps("none")) app.apply(op);
        expect(app.serialize()).not.toContain("<nav");
    });

    it("SSR: con tabs nativas sí emite <nav>", () => {
        const app = createHtmlApplicator();
        for (const op of shellOps()) app.apply(op);
        expect(app.serialize()).toContain("<nav");
    });
});
