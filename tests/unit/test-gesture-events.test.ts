// @vitest-environment jsdom
// ADR-0179 — eventos declarados que ningún backend despachaba
// (longPress, shortcut) y los aproximados (pan, submit): contrato de
// payload, normalización de combos y despacho real en el backend web.
import { describe, it, expect, vi, afterEach } from "vitest";
import { createWebApplier, LONG_PRESS_MS, GESTURE_SLOP_PX } from "../../src/backends/web";
import { EVENT_CONTRACT_VERSION } from "../../src/events";
import { IR_VERSION } from "../../src/ir/schema";
import {
    comboOfKey, firesWhileEditing, keyToken, normalizeCombo,
} from "../../src/ir/shortcut";

type Env = { v: number; event: string; origin: string; data: Record<string, unknown> };

function mount(type: string) {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const got: Env[] = [];
    const handlers = {
        h: (e?: unknown) => got.push(e as Env),
        p: (e?: unknown) => got.push(e as Env),
    };
    const applier = createWebApplier(container, handlers);
    applier.emit({ op: "create-node", id: 1, type });
    applier.emit({ op: "insert-child", parentId: 0, childId: 1, index: 0 });
    applier.flush();
    const el = container.firstElementChild as HTMLElement;
    const done = () => { applier.destroy(); container.remove(); };
    return { applier, el, got, done };
}

const ptr = (type: string, x: number, y: number, extra: Record<string, unknown> = {}) =>
    new MouseEvent(type, { clientX: x, clientY: y, button: 0, bubbles: true, ...extra });

afterEach(() => { vi.useRealTimers(); });

describe("ADR-0179 — combos canónicos de shortcut", () => {
    it("normaliza alias, orden de modificadores y mod por plataforma", () => {
        expect(normalizeCombo("Mod+S", false)).toBe("ctrl+s");
        expect(normalizeCombo("Mod+S", true)).toBe("meta+s");
        expect(normalizeCombo("Shift + Ctrl + K", false)).toBe("ctrl+shift+k");
        expect(normalizeCombo("cmd+option+Up", false)).toBe("alt+meta+arrowup");
        expect(normalizeCombo("Esc", false)).toBe("escape");
        expect(normalizeCombo("ctrl++", false)).toBe("ctrl+plus");
        expect(normalizeCombo("ctrl+Space", false)).toBe("ctrl+space");
    });

    it("rechaza combos sin tecla o con dos teclas", () => {
        expect(normalizeCombo("ctrl+shift", false)).toBeNull();
        expect(normalizeCombo("a+b", false)).toBeNull();
        expect(normalizeCombo("", false)).toBeNull();
    });

    it("comboOfKey produce la misma forma desde un payload `key`", () => {
        expect(comboOfKey({ key: "S", ctrl: true, shift: true })).toBe("ctrl+shift+s");
        expect(comboOfKey({ key: " ", alt: true })).toBe("alt+space");
        expect(comboOfKey({ key: "ArrowLeft", meta: true })).toBe("meta+arrowleft");
        expect(keyToken("+")).toBe("plus");
    });

    it("teclas sin ctrl/alt/meta no disparan en edición — escape y F sí", () => {
        expect(firesWhileEditing("a")).toBe(false);
        expect(firesWhileEditing("shift+a")).toBe(false);
        expect(firesWhileEditing("ctrl+s")).toBe(true);
        expect(firesWhileEditing("escape")).toBe(true);
        expect(firesWhileEditing("f5")).toBe(true);
    });
});

describe("ADR-0179 — reconciler: shortcut viaja en el payload del attach", () => {
    it("prop shortcut → payload {combo} canónico, nunca update-props", async () => {
        const { createReconciler } = await import("../../src/reconciler/reconciler");
        const ops: Array<Record<string, unknown>> = [];
        createReconciler({
            ir: {
                irVersion: IR_VERSION,
                root: {
                    id: "root", type: "button",
                    props: { shortcut: "Mod+Shift+P" },
                    events: { shortcut: { handler: "h" } },
                },
                handlers: { h: { kind: "js" } },
            },
            signals: {},
            emit: (op) => ops.push(op as never),
        });
        const attach = ops.find((o) => o.op === "attach-event" && o.event === "shortcut");
        expect(attach?.payload).toBe(JSON.stringify({ combo: "ctrl+shift+p" }));
        const leaked = ops.filter((o) => o.op === "update-props" &&
            "shortcut" in (o.changedProps as object));
        expect(leaked).toHaveLength(0);
    });

    it("@shortcut sin combo válido no se adjunta", async () => {
        const { createReconciler } = await import("../../src/reconciler/reconciler");
        const ops: Array<Record<string, unknown>> = [];
        const warn = vi.spyOn(console, "warn").mockImplementation(() => { });
        createReconciler({
            ir: {
                irVersion: IR_VERSION,
                root: { id: "root", type: "button", events: { shortcut: { handler: "h" } } },
                handlers: { h: { kind: "js" } },
            },
            signals: {},
            emit: (op) => ops.push(op as never),
        });
        warn.mockRestore();
        expect(ops.some((o) => o.op === "attach-event")).toBe(false);
    });
});

describe("ADR-0179 — longPress en web", () => {
    it("dispara a LONG_PRESS_MS con {x,y} y consume el click siguiente", () => {
        vi.useFakeTimers();
        const { applier, el, got, done } = mount("button");
        applier.emit({ op: "attach-event", id: 1, event: "longPress", handler: "h" });
        applier.emit({ op: "attach-event", id: 1, event: "press", handler: "p" });
        applier.flush();
        el.dispatchEvent(ptr("pointerdown", 30, 12));
        vi.advanceTimersByTime(LONG_PRESS_MS - 1);
        expect(got).toHaveLength(0);
        vi.advanceTimersByTime(1);
        expect(got).toHaveLength(1);
        expect(got[0]).toMatchObject({
            v: EVENT_CONTRACT_VERSION, event: "longPress", origin: "user", data: { x: 30, y: 12 },
        });
        el.dispatchEvent(ptr("pointerup", 30, 12));
        el.click();
        expect(got.map((e) => e.event)).toEqual(["longPress"]);
        // Un tap normal después vuelve a ser press.
        el.dispatchEvent(ptr("pointerdown", 30, 12));
        el.dispatchEvent(ptr("pointerup", 30, 12));
        el.click();
        expect(got.map((e) => e.event)).toEqual(["longPress", "press"]);
        done();
    });

    it("moverse más del slop o soltar antes cancela", () => {
        vi.useFakeTimers();
        const { applier, el, got, done } = mount("button");
        applier.emit({ op: "attach-event", id: 1, event: "longPress", handler: "h" });
        applier.flush();
        el.dispatchEvent(ptr("pointerdown", 0, 0));
        el.dispatchEvent(ptr("pointermove", GESTURE_SLOP_PX + 1, 0));
        vi.advanceTimersByTime(LONG_PRESS_MS * 2);
        el.dispatchEvent(ptr("pointerdown", 0, 0));
        el.dispatchEvent(ptr("pointerup", 0, 0));
        vi.advanceTimersByTime(LONG_PRESS_MS * 2);
        expect(got).toHaveLength(0);
        done();
    });

    it("detach retira el timer y los listeners", () => {
        vi.useFakeTimers();
        const { applier, el, got, done } = mount("button");
        applier.emit({ op: "attach-event", id: 1, event: "longPress", handler: "h" });
        applier.flush();
        el.dispatchEvent(ptr("pointerdown", 0, 0));
        applier.emit({ op: "detach-event", id: 1, event: "longPress" });
        applier.flush();
        vi.advanceTimersByTime(LONG_PRESS_MS * 2);
        expect(got).toHaveLength(0);
        done();
    });
});

describe("ADR-0179 — pan en web", () => {
    it("start tras el slop, move con dx/dy acumulado, end al soltar; sin press", () => {
        const { applier, el, got, done } = mount("column");
        applier.emit({ op: "attach-event", id: 1, event: "pan", handler: "h" });
        applier.emit({ op: "attach-event", id: 1, event: "press", handler: "p" });
        applier.flush();
        el.dispatchEvent(ptr("pointerdown", 10, 10));
        el.dispatchEvent(ptr("pointermove", 12, 10));
        expect(got).toHaveLength(0);
        el.dispatchEvent(ptr("pointermove", 30, 15));
        el.dispatchEvent(ptr("pointermove", 50, 20));
        el.dispatchEvent(ptr("pointerup", 55, 20));
        el.click();
        expect(got.map((e) => e.data)).toEqual([
            { phase: "start", x: 30, y: 15, dx: 20, dy: 5 },
            { phase: "move", x: 50, y: 20, dx: 40, dy: 10 },
            { phase: "end", x: 55, y: 20, dx: 45, dy: 10 },
        ]);
        expect(got.every((e) => e.event === "pan")).toBe(true);
        expect(el.style.touchAction).toBe("none");
        done();
    });

    it("pointercancel cierra con cancel; sin superar el slop no hay pan", () => {
        const { applier, el, got, done } = mount("column");
        applier.emit({ op: "attach-event", id: 1, event: "pan", handler: "h" });
        applier.flush();
        el.dispatchEvent(ptr("pointerdown", 0, 0));
        el.dispatchEvent(ptr("pointermove", 3, 3));
        el.dispatchEvent(ptr("pointerup", 3, 3));
        expect(got).toHaveLength(0);
        el.dispatchEvent(ptr("pointerdown", 0, 0));
        el.dispatchEvent(ptr("pointermove", 20, 0));
        el.dispatchEvent(ptr("pointercancel", 20, 0));
        expect(got.map((e) => (e.data as { phase: string }).phase)).toEqual(["start", "cancel"]);
        done();
    });
});

describe("ADR-0179 — submit en web", () => {
    it("Enter en text-input → {text}; nunca durante composición", () => {
        const { applier, el, got, done } = mount("text-input");
        applier.emit({ op: "attach-event", id: 1, event: "submit", handler: "h" });
        applier.flush();
        const input = el as HTMLInputElement;
        input.value = "hola";
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true }));
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }));
        expect(got).toHaveLength(1);
        expect(got[0]).toMatchObject({ event: "submit", data: { text: "hola" } });
        done();
    });
});

describe("ADR-0179 — shortcut en web", () => {
    const key = (k: string, mods: Record<string, boolean> = {}) =>
        new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...mods });

    it("ámbito ventana: combo del payload dispara {combo} y previene el default", () => {
        const { applier, got, done } = mount("button");
        applier.emit({
            op: "attach-event", id: 1, event: "shortcut", handler: "h",
            payload: JSON.stringify({ combo: "ctrl+s" }),
        });
        applier.flush();
        const ev = key("s", { ctrlKey: true });
        document.body.dispatchEvent(ev);
        document.body.dispatchEvent(key("s"));
        expect(got).toHaveLength(1);
        expect(got[0]).toMatchObject({ event: "shortcut", data: { combo: "ctrl+s" } });
        expect(ev.defaultPrevented).toBe(true);
        applier.emit({ op: "detach-event", id: 1, event: "shortcut" });
        applier.flush();
        document.body.dispatchEvent(key("s", { ctrlKey: true }));
        expect(got).toHaveLength(1);
        done();
    });

    it("con foco en un campo, una tecla sin modificador no dispara; escape sí", () => {
        const a = mount("button");
        a.applier.emit({
            op: "attach-event", id: 1, event: "shortcut", handler: "h",
            payload: JSON.stringify({ combo: "k" }),
        });
        a.applier.flush();
        const b = mount("button");
        b.applier.emit({
            op: "attach-event", id: 1, event: "shortcut", handler: "h",
            payload: JSON.stringify({ combo: "escape" }),
        });
        b.applier.flush();
        const field = document.createElement("input");
        document.body.appendChild(field);
        field.focus();
        field.dispatchEvent(key("k"));
        field.dispatchEvent(key("Escape"));
        expect(a.got).toHaveLength(0);
        expect(b.got).toHaveLength(1);
        field.blur();
        document.body.dispatchEvent(key("k"));
        expect(a.got).toHaveLength(1);
        field.remove();
        a.done(); b.done();
    });

    it("mismo combo en dos nodos: gana el último adjuntado y vivo", () => {
        const a = mount("button");
        const b = mount("button");
        for (const m of [a, b]) {
            m.applier.emit({
                op: "attach-event", id: 1, event: "shortcut", handler: "h",
                payload: JSON.stringify({ combo: "ctrl+k" }),
            });
            m.applier.flush();
        }
        document.body.dispatchEvent(key("k", { ctrlKey: true }));
        expect([a.got.length, b.got.length]).toEqual([0, 1]);
        b.done();
        document.body.dispatchEvent(key("k", { ctrlKey: true }));
        expect([a.got.length, b.got.length]).toEqual([1, 1]);
        a.done();
    });
});
