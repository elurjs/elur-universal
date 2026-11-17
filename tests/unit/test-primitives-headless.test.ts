// ADR-0203 — primitivas headless: Tabs, Accordion, Select y PinInput.
// Se montan con renderTestScreen (reconciler real, sin DOM) y se
// verifican state + roles/estados semánticos + render por defecto.

import { describe, it, expect } from "vitest";
import {
    createAccordion, createPinInput, createSelect, createTabs, ui,
} from "../../src";
import { renderTestScreen } from "../../src/testing";

describe("primitivas headless (ADR-0203)", () => {
    it("Tabs: selección, roles y panel visible", () => {
        const tabs = createTabs({
            items: [
                { id: "a", label: "A", content: () => ui`<text>Panel A</text>` },
                { id: "b", label: "B", content: () => ui`<text>Panel B</text>` },
            ],
        });
        const screen = renderTestScreen(tabs.render());
        expect(tabs.value.value).toBe("a");
        const tabButtons = screen.byRole("tab");
        expect(tabButtons.length).toBe(2);
        screen.fire.press(tabButtons[1]);
        expect(tabs.value.value).toBe("b");
        const panels = screen.findAll((n) => n.semantics.role === "tabpanel");
        expect(panels.length).toBe(2);
        expect(panels[1].style.display).toBe("flex");
        expect(panels[0].style.display).toBe("none");
        expect(screen.text(screen.root)).toContain("Panel B");
    });

    it("Accordion: toggle simple y multiple", () => {
        const acc = createAccordion({
            items: [
                { id: "a", label: "A" },
                { id: "b", label: "B" },
            ],
        });
        const screen = renderTestScreen(acc.render());
        const triggers = screen.byRole("button");
        screen.fire.press(triggers[0]);
        expect(acc.isOpen("a")).toBe(true);
        expect(acc.isOpen("b")).toBe(false);
        screen.fire.press(triggers[1]);
        expect(acc.isOpen("a")).toBe(false);
        expect(acc.isOpen("b")).toBe(true);
        screen.fire.press(triggers[1]);
        expect(acc.isOpen("b")).toBe(false);
    });

    it("Select: abre, elige y cierra", () => {
        const sel = createSelect({
            items: [
                { id: "a", label: "Opción A" },
                { id: "b", label: "Opción B" },
            ],
        });
        const screen = renderTestScreen(sel.render());
        screen.fire.press(screen.byRole("combobox")[0]);
        expect(sel.open.value).toBe(true);
        expect(screen.findAll((n) =>
            n.semantics.role === "listbox")[0].style.display).toBe("flex");
        screen.fire.press(screen.byRole("option")[1]);
        expect(sel.value.value).toBe("b");
        expect(sel.open.value).toBe(false);
        expect(screen.text(screen.root)).toContain("Opción B");
    });

    it("PinInput: escribe dígitos y respeta el límite", () => {
        const pin = createPinInput({ length: 4 });
        const screen = renderTestScreen(pin.render());
        const inputs = screen.findAll((n) => n.type === "text-input");
        expect(inputs.length).toBe(4);
        screen.fire.input(inputs[0], "1");
        expect(pin.value.value).toBe("1");
        screen.fire.input(inputs[1], "2");
        expect(pin.value.value).toBe("12");
        pin.setValue("9 8 7 6 5");
        expect(pin.value.value).toBe("9876");
        pin.clear();
        expect(pin.value.value).toBe("");
    });
});
