// @vitest-environment jsdom
// Regresión del carril `dark` de la matriz de paridad (ADR-0154): el path
// SSR+hydrate no pasaba por createWebApplier → matchMedia y la cookie de
// tema jamás se cableaban — el esquema del SO quedaba siempre "light".
// installWebThemeEnvironment es la pieza compartida por mount y hydrate.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { installWebThemeEnvironment } from "../../src/backends/web/index";
import {
    createTheme,
    setSystemColorScheme,
    systemColorScheme,
} from "../../src/style/theme";

type Mq = { matches: boolean; addEventListener?: (t: string, cb: (e: { matches: boolean }) => void) => void };

function stubMatchMedia(matches: boolean) {
    const mq: Mq = { matches };
    let listener: ((e: { matches: boolean }) => void) | undefined;
    mq.addEventListener = (_t, cb) => { listener = cb; };
    Object.defineProperty(window, "matchMedia", {
        configurable: true, writable: true, value: () => mq,
    });
    return { flip: (v: boolean) => { mq.matches = v; listener?.({ matches: v }); } };
}

let origMq: unknown;
beforeEach(() => {
    origMq = (window as { matchMedia?: unknown }).matchMedia;
    setSystemColorScheme("light");
    document.documentElement.removeAttribute("data-elur-scheme");
    document.cookie = "";
});
afterEach(() => {
    Object.defineProperty(window, "matchMedia", {
        configurable: true, writable: true, value: origMq,
    });
});

describe("installWebThemeEnvironment (ADR-0132/0141)", () => {
    it("siembra systemColorScheme desde prefers-color-scheme", () => {
        stubMatchMedia(true);
        installWebThemeEnvironment(document);
        expect(systemColorScheme.value).toBe("dark");
        expect(document.documentElement.getAttribute("data-elur-scheme")).toBe("dark");
    });

    it("sigue los cambios del SO y el attr acompaña", () => {
        const mq = stubMatchMedia(false);
        installWebThemeEnvironment(document);
        expect(document.documentElement.getAttribute("data-elur-scheme")).toBe("light");
        mq.flip(true);
        expect(systemColorScheme.value).toBe("dark");
        expect(document.documentElement.getAttribute("data-elur-scheme")).toBe("dark");
    });

    it("elección explícita de tema gana al SO en el attr (sink de cookie)", () => {
        const mq = stubMatchMedia(true); // OS dark
        installWebThemeEnvironment(document);
        const theme = createTheme({
            modes: { day: { x: "1" }, night: { x: "2" } },
            initial: "system",
            system: { light: "day", dark: "night" },
            cookie: "test.scheme",
        });
        expect(document.documentElement.getAttribute("data-elur-scheme")).toBe("dark");
        theme.set("day"); // override explícito → esquema resuelto light
        expect(document.documentElement.getAttribute("data-elur-scheme")).toBe("light");
        mq.flip(false);
        // El OS cambió pero el usuario eligió "day" — el attr NO lo sigue
        expect(document.documentElement.getAttribute("data-elur-scheme")).toBe("light");
    });
});
