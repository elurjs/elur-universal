// ADR-0199 — arnés de pantallas DOM-free (`@elurjs/universal/testing`):
// monta el UIResult real en memoria, busca por texto/rol/label y dispara
// eventos con el mismo envelope que producción.

import { describe, it, expect } from "vitest";
import { signal } from "@elurjs/core/signals";
import { ui } from "../../src/ir/ui";
import { renderTestScreen } from "../../src/testing";

describe("renderTestScreen (DOM-free)", () => {
    it("monta, busca por texto/rol y dispara press", () => {
        const n = signal(0);
        const screen = renderTestScreen(ui`
            <column>
                <text>n=${n}</text>
                <button label="Incrementar" @press=${() => n.update((v) => v + 1)}>
                    <text>+</text>
                </button>
            </column>
        `);
        expect(screen.byText("n=0").length).toBeGreaterThan(0);
        const btn = screen.findAll((x) => x.type === "button")[0];
        expect(btn).toBeTruthy();
        expect(screen.byLabel("Incrementar")).toContain(btn);
        screen.fire.press(btn);
        expect(screen.text(screen.root)).toContain("n=1");
        screen.unmount();
        expect(screen.nodes.size).toBe(0);
        expect(screen.root).toBeNull();
    });

    it("fire.input entrega el envelope y actualiza la signal", () => {
        const name = signal("");
        const screen = renderTestScreen(ui`
            <column>
                <text-input
                    value=${name}
                    @input=${(e: unknown) => {
                        const d = (e as { data?: { text?: string } }).data;
                        name.value = d?.text ?? "";
                    }}
                />
            </column>
        `);
        const input = screen.findAll((x) => x.type === "text-input")[0];
        screen.fire.input(input, "Ada");
        expect(name.value).toBe("Ada");
    });

    it("fire.change entrega checked (switch/checkbox)", () => {
        const on = signal(false);
        const screen = renderTestScreen(ui`
            <switch checked=${on} @change=${(e: unknown) => {
                const d = (e as { data?: { checked?: boolean } }).data;
                on.value = Boolean(d?.checked);
            }} />
        `);
        const sw = screen.findAll((x) => x.type === "switch")[0];
        screen.fire.change(sw, true);
        expect(on.value).toBe(true);
    });

    it("un nodo sin handler falla con un mensaje explícito", () => {
        const screen = renderTestScreen(ui`<column><text>hola</text></column>`);
        const text = screen.findAll((x) => x.type === "text")[0];
        expect(() => screen.fire.press(text)).toThrow(/no tiene handler/);
    });
});
