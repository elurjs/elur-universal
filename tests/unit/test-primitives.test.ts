// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { signal } from "@elurjs/core/signals";
import { ui } from "../../src/ir/ui";
import { renderIR } from "../../src/backends/web";

const PNG =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

describe("primitivas switch/slider/image", () => {
    it("switch → input[role=switch], change dispara handler con checked", async () => {
        const container = document.createElement("div");
        const on = signal(false);
        let got: unknown;
        const { document: doc, signals, handlers } = ui`
            <column><switch checked=${on} @change=${(v: unknown) => { got = v; }} /></column>
        `;
        renderIR({ container, ir: doc, signals, handlers });

        const sw = container.querySelector("input") as HTMLInputElement;
        expect(sw.type).toBe("checkbox");
        expect(sw.getAttribute("role")).toBe("switch");

        sw.checked = true;
        sw.dispatchEvent(new Event("change", { bubbles: true }));
        // ADR-0047: el handler recibe el envelope, no el Event DOM.
        const env = got as { event: string; data: { checked: boolean } };
        expect(env.event).toBe("change");
        expect(env.data.checked).toBe(true);
    });

    it("slider → input[type=range], input dispara handler", () => {
        const container = document.createElement("div");
        let got: unknown;
        const { document: doc, signals, handlers } = ui`
            <column><slider min=${0} max=${100} value=${40} @input=${(v: unknown) => { got = v; }} /></column>
        `;
        renderIR({ container, ir: doc, signals, handlers });

        const sl = container.querySelector("input") as HTMLInputElement;
        expect(sl.type).toBe("range");
        expect(sl.min).toBe("0");
        expect(sl.max).toBe("100");

        sl.value = "75";
        sl.dispatchEvent(new Event("input", { bubbles: true }));
        // ADR-0047: envelope uniforme — slider reporta progress numérico.
        const env = got as { event: string; data: { progress?: number } };
        expect(env.event).toBe("input");
        expect(env.data.progress).toBe(75);
    });

    it("image → img con src", () => {
        const container = document.createElement("div");
        const { document: doc, signals, handlers } = ui`
            <column><image src=${PNG} /></column>
        `;
        renderIR({ container, ir: doc, signals, handlers });
        const img = container.querySelector("img") as HTMLImageElement;
        expect(img).toBeTruthy();
        expect(img.src).toContain("data:image/png;base64");
    });

    it("texto ligado a signal actualiza tras change del switch", async () => {
        const container = document.createElement("div");
        const on = signal(false);
        const { document: doc, signals, handlers } = ui`
            <column>
                <switch @change=${(e: unknown) => { on.value = (e as Event).target ? ((e as Event).target as HTMLInputElement).checked : !on.value; }} />
                <text>Estado: ${on}</text>
            </column>
        `;
        renderIR({ container, ir: doc, signals, handlers });

        const sw = container.querySelector("input") as HTMLInputElement;
        const label = container.querySelector("span")!;
        expect(label.textContent).toContain("false");

        sw.checked = true;
        sw.dispatchEvent(new Event("change", { bubbles: true }));
        await new Promise((r) => requestAnimationFrame(() => r(null)));
        expect(label.textContent).toContain("true");
    });
});
