// ADR-0205 — P1.3 fase 2: NumberInput, RatingGroup, SegmentedControl,
// Steps, Tooltip, Popover y Combobox. Se montan con el arnés DOM-free
// (renderTestScreen) y se verifica estado + roles/estados + render.

import { describe, it, expect } from "vitest";
import {
    createCombobox, createNumberInput, createPopover, createRatingGroup,
    createSegmentedControl, createSteps, createTooltip, ui,
} from "../../src";
import { renderTestScreen } from "../../src/testing";

describe("primitivas headless fase 2 (ADR-0205)", () => {
    it("NumberInput: clamp, paso y spinbutton", () => {
        const qty = createNumberInput({
            min: 1, max: 5, step: 0.5, precision: 1,
        });
        expect(qty.value.value).toBe(1);
        qty.increment();
        expect(qty.value.value).toBe(1.5);
        qty.set(99);
        expect(qty.value.value).toBe(5);
        qty.decrement();
        expect(qty.value.value).toBe(4.5);
        qty.set(-3);
        expect(qty.value.value).toBe(1);
        // Eco programático del binding (Android): no es edición de usuario.
        qty.inputProps().onInput({ origin: "program", data: { text: "3" } });
        expect(qty.value.value).toBe(1);

        const screen = renderTestScreen(qty.render());
        const spin = screen.byRole("spinbutton");
        expect(spin.length).toBe(1);
        expect(spin[0].semantics.valueNow).toBe(1);
        screen.fire.press(screen.byLabel("Aumentar")[0]);
        expect(qty.value.value).toBe(1.5);
        expect(spin[0].props.value).toBe("1.5");
    });

    it("RatingGroup: radio, checked y allowClear", () => {
        const rating = createRatingGroup({ max: 5, allowClear: true });
        const screen = renderTestScreen(rating.render());
        const radios = screen.byRole("radio");
        expect(radios.length).toBe(5);

        screen.fire.press(radios[2]);
        expect(rating.value.value).toBe(3);
        expect(radios[2].semantics.checked).toBe(true);
        expect(radios[1].semantics.checked).toBe(false);
        expect(screen.text(screen.root)).toContain("★★★☆☆");

        screen.fire.press(radios[2]);
        expect(rating.value.value).toBe(0);
    });

    it("SegmentedControl: selección única y roles radio", () => {
        const seg = createSegmentedControl({
            items: [
                { id: "day", label: "Día" },
                { id: "week", label: "Semana" },
                { id: "month", label: "Mes" },
            ],
        });
        const screen = renderTestScreen(seg.render());
        expect(seg.value.value).toBe("day");
        const radios = screen.byRole("radio");
        expect(radios.length).toBe(3);

        screen.fire.press(radios[1]);
        expect(seg.value.value).toBe("week");
        expect(radios[1].semantics.checked).toBe(true);
        expect(radios[0].semantics.checked).toBe(false);
    });

    it("Steps: índice acotado, navegación y estado del paso", () => {
        const steps = createSteps({
            steps: [
                { id: "a", label: "Cuenta" },
                { id: "b", label: "Perfil" },
                { id: "c", label: "Pago" },
            ],
        });
        const screen = renderTestScreen(steps.render());
        expect(steps.status.value).toBe("Paso 1 de 3");
        expect(screen.byRole("button").length).toBe(3);
        expect(screen.byLabel("Cuenta")[0].semantics.selected).toBe(true);

        steps.next();
        expect(steps.index.value).toBe(1);
        expect(steps.status.value).toBe("Paso 2 de 3");
        steps.goTo(99);
        expect(steps.index.value).toBe(2);
        expect(steps.status.value).toBe("Paso 3 de 3");
        steps.previous();
        expect(steps.index.value).toBe(1);

        steps.goTo(0);
        screen.fire.press(screen.byLabel("Pago")[0]);
        expect(steps.index.value).toBe(2);
    });

    it("Tooltip: pointer/focus abren, leave/blur cierran", () => {
        const tip = createTooltip({ content: "Guardar cambios" });
        const screen = renderTestScreen(tip.render());
        const tooltip = screen.byRole("tooltip")[0];
        const trigger = screen.byLabel("Más información")[0];
        expect(tooltip.style.display).toBe("none");
        expect(trigger.semantics.hint).toBe("Guardar cambios");

        screen.fire.custom(trigger, "pointer", { phase: "enter", x: 1, y: 1 });
        expect(tip.open.value).toBe(true);
        expect(tooltip.style.display).toBe("flex");

        screen.fire.custom(trigger, "pointer", { phase: "leave", x: 1, y: 1 });
        expect(tip.open.value).toBe(false);
        expect(tooltip.style.display).toBe("none");

        screen.fire.custom(trigger, "focus", {});
        expect(tip.open.value).toBe(true);
        screen.fire.custom(trigger, "blur", {});
        expect(tip.open.value).toBe(false);
    });

    it("Popover: toggle, expanded y dialog visible", () => {
        const pop = createPopover({
            label: "Filtros",
            content: () => ui`<text>Contenido</text>`,
        });
        const screen = renderTestScreen(pop.render());
        const trigger = screen.byLabel("Filtros")[0];
        const dialog = screen.byRole("dialog")[0];
        expect(dialog.style.display).toBe("none");
        expect(trigger.semantics.expanded).toBe(false);

        screen.fire.press(trigger);
        expect(pop.open.value).toBe(true);
        expect(dialog.style.display).toBe("flex");
        expect(trigger.semantics.expanded).toBe(true);
        expect(screen.text(dialog)).toContain("Contenido");

        screen.fire.press(trigger);
        expect(pop.open.value).toBe(false);
        expect(dialog.style.display).toBe("none");
    });

    it("Combobox: búsqueda, teclado, selección y cierre", () => {
        const combo = createCombobox({
            items: [
                { id: "ana", label: "Ana" },
                { id: "bruno", label: "Bruno" },
                { id: "carla", label: "Carla" },
            ],
        });
        const screen = renderTestScreen(combo.render());
        const input = screen.byRole("combobox")[0];
        const listbox = screen.byRole("listbox")[0];
        expect(listbox.style.display).toBe("none");

        screen.fire.custom(input, "key", { key: "ArrowDown" });
        expect(combo.open.value).toBe(true);
        expect(listbox.style.display).toBe("flex");
        expect(combo.active.value).toBe("ana");

        // La opción activa se anuncia `focused` (equivalente de
        // aria-activedescendant dentro del vocabulario cerrado).
        expect(combo.optionProps("ana").focused).toBe(true);
        expect(combo.optionProps("bruno").focused).toBe(false);
        screen.fire.custom(input, "key", { key: "ArrowDown" });
        expect(combo.active.value).toBe("bruno");
        expect(combo.optionProps("bruno").focused).toBe(true);

        screen.fire.input(input, "br");
        expect(combo.query.value).toBe("br");
        const options = screen.byRole("option");
        expect(options.find((o) => o.semantics.label === "Bruno")!.style.display)
            .toBe("flex");
        expect(options.find((o) => o.semantics.label === "Ana")!.style.display)
            .toBe("none");

        screen.fire.press(
            options.find((o) => o.semantics.label === "Bruno")!,
        );
        expect(combo.value.value).toBe("bruno");
        expect(combo.open.value).toBe(false);
        expect(input.props.value).toBe("Bruno");
        // El eco programático del value (Android) no reabre el listbox.
        combo.inputProps().onInput({
            origin: "program", data: { text: "Bruno" },
        });
        expect(combo.open.value).toBe(false);

        screen.fire.custom(input, "key", { key: "ArrowDown" });
        expect(combo.open.value).toBe(true);
        screen.fire.custom(input, "key", { key: "Escape" });
        expect(combo.open.value).toBe(false);
    });
});
