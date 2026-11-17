// ADR-0201 — props de texto/input portables, fase 1: web materializa
// maxLines/textOverflow/selectable, multiline/rows/readOnly,
// autoCapitalize/spellcheck y variant. Android/Linux tienen la misma
// intención en sus aplicadores (verificación on-device pendiente).

// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { ui } from "../../src/ir/ui";
import { renderIR } from "../../src/backends/web";

describe("text/input props (ADR-0201)", () => {
    it("text: maxLines, textOverflow y selectable", () => {
        const container = document.createElement("div");
        const { document: doc, signals, handlers } = ui`
            <column>
                <text maxLines=${2} textOverflow="ellipsis" selectable=${true}>
                    Texto suficientemente largo para recortar
                </text>
            </column>
        `;
        renderIR({ container, ir: doc, signals, handlers });
        const el = container.querySelector("span") as HTMLElement;
        expect(el).toBeTruthy();
        expect(el.style.display).toBe("-webkit-box");
        expect(el.style.overflow).toBe("hidden");
        expect(el.style.textOverflow).toBe("ellipsis");
        expect(el.style.getPropertyValue("user-select")).toBe("text");
    });

    it("text-input: multiline/rows/readOnly/autoCapitalize/spellcheck en el textarea", () => {
        const container = document.createElement("div");
        const { document: doc, signals, handlers } = ui`
            <column>
                <text-input
                    multiline=${true}
                    rows=${4}
                    readOnly=${true}
                    autoCapitalize="words"
                    spellcheck=${false}
                />
            </column>
        `;
        renderIR({ container, ir: doc, signals, handlers });
        const ta = container.querySelector("textarea") as HTMLTextAreaElement;
        expect(ta).toBeTruthy();
        expect(ta.rows).toBe(4);
        expect(ta.readOnly).toBe(true);
        expect(ta.getAttribute("autocapitalize")).toBe("words");
        expect(ta.spellcheck).toBe(false);
        expect(container.querySelector("input")).toBeNull();
    });

    it("switch variant checkbox/radio usa el input y rol nativos", () => {
        const container = document.createElement("div");
        const { document: doc, signals, handlers } = ui`
            <column>
                <switch variant="checkbox" checked=${true} />
                <switch variant="radio" />
            </column>
        `;
        renderIR({ container, ir: doc, signals, handlers });
        const inputs = container.querySelectorAll("input");
        expect(inputs.length).toBe(2);
        expect((inputs[0] as HTMLInputElement).type).toBe("checkbox");
        expect(inputs[0].getAttribute("role")).toBe("checkbox");
        expect((inputs[1] as HTMLInputElement).type).toBe("radio");
        expect(inputs[1].getAttribute("role")).toBe("radio");
    });
});
