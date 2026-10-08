// tests/unit/test-visual-parity-align.test.ts — alineación estructural
// del carril --screens (cli/parity-align.mjs). Los deeplinks montan la
// ruta sobre un stack previo en el host (ids continuos) mientras el SSR
// web renumera desde 1 — los árboles son isomorfos pero los ids no.

import { describe, it, expect } from "vitest";
// @ts-expect-error — módulo CLI sin tipos (Bun lo corre como mjs+ts)
import { alignNativeToWeb } from "../../cli/parity-align.mjs";

const n = (rect: number[], parent: string | null, type = "column") =>
    ({ rect, parent, type });
const nn = (rect: number[], parent: string | null) => ({ rect, parent });

describe("alignNativeToWeb — carril deeplink", () => {
    it("árboles idénticos con ids desplazados se remapean 1:1", () => {
        const web = {
            1: n([0, 0, 390, 844], null, "shell"),
            2: n([0, 0, 390, 844], "1"),
            3: n([0, 0, 390, 50], "2", "row"),
            4: n([8, 8, 60, 20], "3", "text"),
        };
        const native = {
            1: nn([0, 0, 390, 844], null),
            180: nn([0, 0, 390, 844], "1"),
            181: nn([0, 0, 390, 50], "180"),
            182: nn([8, 8, 60, 20], "181"),
        };
        const r = alignNativeToWeb(web, native);
        expect(Object.keys(r.native).sort()).toEqual(["1", "2", "3", "4"]);
        expect(r.native["2"].parent).toBe("1");
        expect(r.native["4"].parent).toBe("3");
        expect(r.absorbed).toBe(0);
    });

    it("hijos de button web quedan absorbidos si el host no los traza", () => {
        const web = {
            1: n([0, 0, 390, 844], null, "shell"),
            2: n([0, 0, 390, 42], "1", "button"),
            3: n([0, 0, 390, 42], "2", "text"),
        };
        const native = {
            50: nn([0, 0, 390, 844], null),
            51: nn([0, 0, 390, 42], "50"),
        };
        const r = alignNativeToWeb(web, native);
        expect(r.absorbed).toBe(1);
        expect(r.web["3"]).toBeUndefined();
        expect(Object.keys(r.web)).toEqual(["1", "2"]);
        expect(Object.keys(r.native)).toEqual(["1", "2"]);
    });

    it("hijos de button sí trazados por el host se emparejan normal", () => {
        const web = {
            1: n([0, 0, 390, 844], null, "shell"),
            2: n([0, 0, 390, 42], "1", "button"),
            3: n([0, 0, 390, 42], "2", "text"),
        };
        const native = {
            50: nn([0, 0, 390, 844], null),
            51: nn([0, 0, 390, 42], "50"),
            52: nn([0, 0, 390, 42], "51"),
        };
        const r = alignNativeToWeb(web, native);
        expect(r.absorbed).toBe(0);
        expect(r.native["3"].parent).toBe("2");
    });

    it("nodos nativos sin pareja quedan como solo-nativo (nx)", () => {
        const web = {
            1: n([0, 0, 390, 844], null, "shell"),
            2: n([0, 0, 390, 100], "1"),
        };
        const native = {
            10: nn([0, 0, 390, 844], null),
            11: nn([0, 0, 390, 100], "10"),
            12: nn([0, 0, 0, 0], "10"),
        };
        const r = alignNativeToWeb(web, native);
        expect(r.native["nx12"]).toBeDefined();
        expect(r.native["nx12"].parent).toBe("1");
        expect(Object.keys(r.native)).toHaveLength(3);
    });

    it("nodos web sin pareja nativa se conservan (solo-web)", () => {
        const web = {
            1: n([0, 0, 390, 844], null, "shell"),
            2: n([0, 0, 390, 100], "1"),
            3: n([0, 100, 390, 50], "1"),
        };
        const native = {
            10: nn([0, 0, 390, 844], null),
            11: nn([0, 0, 390, 100], "10"),
        };
        const r = alignNativeToWeb(web, native);
        expect(r.web["3"]).toBeDefined();
        expect(r.native["3"]).toBeUndefined();
    });
});
