// ADR-0210 — P1.3 fase 3: Menu, TreeView y Pagination. Estado +
// prop-getters + render, verificados con el arnés DOM-free.

import { describe, it, expect } from "vitest";
import {
    createMenu, createPagination, createTreeView,
} from "../../src";
import { renderTestScreen } from "../../src/testing";

describe("primitivas de navegación (ADR-0210)", () => {
    it("Menu: abre, navega por teclado, elige y cierra", () => {
        let chosen = "";
        const menu = createMenu({
            label: "Acciones",
            items: [
                { id: "edit", label: "Editar", onSelect: () => { chosen = "edit"; } },
                { id: "delete", label: "Borrar", disabled: true },
                { id: "share", label: "Compartir", danger: true, onSelect: () => { chosen = "share"; } },
            ],
        });
        const screen = renderTestScreen(menu.render());
        const trigger = screen.byLabel("Acciones")[0];
        const menuNode = screen.byRole("menu")[0];
        expect(menuNode.style.display).toBe("none");
        expect(trigger.semantics.expanded).toBe(false);

        screen.fire.press(trigger);
        expect(menu.open.value).toBe(true);
        expect(menuNode.style.display).toBe("flex");
        expect(menu.active.value).toBe("edit");

        screen.fire.custom(trigger, "key", { key: "ArrowDown" });
        expect(menu.active.value).toBe("share"); // salta el disabled
        screen.fire.press(screen.byLabel("Borrar")[0]);
        expect(menu.open.value).toBe(true);     // disabled no cierra

        screen.fire.press(screen.byLabel("Compartir")[0]);
        expect(chosen).toBe("share");
        expect(menu.open.value).toBe(false);
        expect(menu.active.value).toBeNull();   // highlight se limpia al cerrar

        screen.fire.press(trigger);
        screen.fire.custom(trigger, "key", { key: "Escape" });
        expect(menu.open.value).toBe(false);
    });

    it("TreeView: expande/colapsa, selecciona y expone roles", () => {
        const tree = createTreeView({
            label: "Archivos",
            nodes: [
                {
                    id: "a", label: "A",
                    children: [
                        { id: "a1", label: "A1" },
                        { id: "a2", label: "A2" },
                    ],
                },
                { id: "b", label: "B" },
            ],
        });
        const screen = renderTestScreen(tree.render());
        const items = screen.byRole("treeitem");
        expect(items.length).toBe(4);
        const item = (label: string) =>
            items.find((n) => n.semantics.label === label)!;
        const a = item("A");
        expect(a.semantics.expanded).toBe(false);

        screen.fire.press(a);
        expect(tree.selected.value).toBe("a");
        expect(tree.isExpanded("a")).toBe(true);
        expect(a.semantics.expanded).toBe(true);
        expect(a.semantics.selected).toBe(true);
        expect(screen.text(screen.root)).toContain("▾ A");

        screen.fire.press(item("A1"));
        expect(tree.selected.value).toBe("a1");
        expect(tree.isExpanded("a")).toBe(true);
        expect(item("A1").semantics.selected).toBe(true);

        screen.fire.press(a);
        expect(tree.isExpanded("a")).toBe(false);
        expect(screen.text(screen.root)).toContain("▸ A");
        expect(tree.nodeProps("b").expanded).toBeUndefined();
    });

    it("Pagination: ventana, límites y selección", () => {
        const pager = createPagination({ pageCount: 10, windowSize: 5 });
        const screen = renderTestScreen(pager.render());
        expect(pager.pageNumbers()).toEqual([1, 2, 3, 4, 5]);
        expect(screen.byRole("navigation").length).toBe(1);
        expect(screen.byLabel("Página 1")[0].semantics.selected).toBe(true);

        pager.next();
        expect(pager.page.value).toBe(2);
        pager.previous();
        pager.previous();
        expect(pager.page.value).toBe(1);

        pager.goTo(99);
        expect(pager.page.value).toBe(10);
        expect(pager.pageNumbers()).toEqual([6, 7, 8, 9, 10]);
        expect(screen.byLabel("Página 10")[0].semantics.selected).toBe(true);
        expect(screen.byLabel("Página siguiente")[0].semantics.disabled)
            .toBe(true);
        expect(screen.byLabel("Página anterior")[0].semantics.disabled)
            .toBe(false);

        pager.goTo(0);
        expect(pager.page.value).toBe(1);
    });
});
