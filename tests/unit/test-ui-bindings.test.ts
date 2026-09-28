import { describe, expect, test } from "vitest";
import {
    isUiStyleKey,
    uiBindAdd,
    uiBindCollect,
    uiBindDrop,
    uiBindDropNode,
    uiBindSize,
} from "../../src/animations/uiBindings";

describe("ui-bindings registry", () => {
    test("whitelist: solo claves compositor", () => {
        expect(isUiStyleKey("opacity")).toBe(true);
        expect(isUiStyleKey("translateX")).toBe(true);
        expect(isUiStyleKey("rotate")).toBe(true);
        expect(isUiStyleKey("width")).toBe(false);
        expect(isUiStyleKey("background")).toBe(false);
        expect(isUiStyleKey("padding")).toBe(false);
    });

    test("add/collect: signal → [[viewId, key]]", () => {
        uiBindAdd("s1", 7, "translateX");
        uiBindAdd("s1", 7, "opacity");
        uiBindAdd("s1", 9, "rotate");
        uiBindAdd("s2", 3, "scaleX");
        const got = uiBindCollect(["s1", "s2", "s-none"]);
        expect(got["s1"].sort()).toEqual([
            [7, "opacity"],
            [7, "translateX"],
            [9, "rotate"],
        ].sort());
        expect(got["s2"]).toEqual([[3, "scaleX"]]);
        expect(got["s-none"]).toBeUndefined();
    });

    test("drop por clave: limpia niveles vacíos", () => {
        const before = uiBindSize();
        uiBindAdd("sd", 5, "translateY");
        expect(uiBindSize()).toBe(before + 1);
        uiBindDrop("sd", 5, "translateY");
        expect(uiBindSize()).toBe(before);
        expect(uiBindCollect(["sd"])).toEqual({});
        // drop de clave ausente/no registrada es no-op
        uiBindDrop("sd", 5, "rotate");
        uiBindDrop("inexistente", 1, "rotate");
    });

    test("dropNode: purga el nodo de todas las signals", () => {
        const before = uiBindSize();
        uiBindAdd("sa", 20, "translateX");
        uiBindAdd("sb", 20, "rotate");
        uiBindAdd("sc", 21, "opacity");
        expect(uiBindSize()).toBe(before + 3);
        uiBindDropNode(20);
        expect(uiBindSize()).toBe(before + 1);
        const got = uiBindCollect(["sa", "sb", "sc"]);
        expect(got["sa"]).toBeUndefined();
        expect(got["sb"]).toBeUndefined();
        expect(got["sc"]).toEqual([[21, "opacity"]]);
    });
});
