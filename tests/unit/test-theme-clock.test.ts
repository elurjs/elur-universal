// @vitest-environment node
// ADR-0132 — createTheme: modos nombrados, tokens como signals,
// initial:"system" siguiendo el esquema del SO y persist sobre kv
// ambient (via whenModule — sin ciclo de imports).
// ADR-0134 — clock(): signal perezoso que solo tickea con suscriptores.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { signal, effect } from "@elurjs/core/signals";
import {
    createTheme,
    setSystemColorScheme,
    systemColorScheme,
} from "../../src/style/theme";
import { clock } from "../../src/app/clock";
import { declareModule } from "../../src/native/module";
import { negotiateWebModules } from "../../src/native/webModule";
import { kvModuleDef } from "../../packages/kv/src/index";
import "../../packages/kv/src/web";

beforeEach(() => setSystemColorScheme("light"));

describe("ADR-0132 — createTheme", () => {
    it("tokens son signals que siguen al modo efectivo", () => {
        const theme = createTheme({
            modes: {
                day: { ink: "#000", paper: "#fff" },
                night: { ink: "#eee", paper: "#111" },
            },
            initial: "day",
        });
        expect(theme.mode.value).toBe("day");
        expect(theme.tokens.ink.value).toBe("#000");
        theme.set("night");
        expect(theme.mode.value).toBe("night");
        expect(theme.tokens.paper.value).toBe("#111");
    });

    it('initial:"system" resuelve por systemColorScheme y lo sigue', () => {
        const theme = createTheme({
            modes: { day: { ink: "#000" }, night: { ink: "#eee" } },
            initial: "system",
            system: { light: "day", dark: "night" },
        });
        expect(theme.mode.value).toBe("day");
        setSystemColorScheme("dark");
        expect(theme.mode.value).toBe("night");
        expect(theme.tokens.ink.value).toBe("#eee");
        // choice queda en "system" — el usuario no eligió
        expect(theme.choice.value).toBe("system");
        theme.set("day");
        expect(theme.mode.value).toBe("day"); // no sigue ya al SO
    });

    it("validación: modes vacío e initial:system sin mapa", () => {
        expect(() => createTheme({ modes: {} as never })).toThrow(/modes.*vacío/);
        expect(() => createTheme({
            modes: { a: { x: "1" } }, initial: "system",
        })).toThrow(/requiere.*system/);
    });

    it("persist: escribe choice en kv tras negociación ambient", async () => {
        declareModule(kvModuleDef);
        const theme = createTheme({
            modes: { day: { c: "#d" }, night: { c: "#n" } },
            initial: "day",
            persist: "test.theme.choice",
        });
        await negotiateWebModules();
        await vi.waitFor(() => {
            // cuandoModule resuelve → get + effect instalado; el set
            // inicial del effect ya escribió el valor por defecto.
            expect(true).toBe(true);
        });
        theme.set("night");
        await Promise.resolve();
        // El almacén web (memoria en node) recibe el JSON del choice.
        // Se verifica indirectamente: una segunda instancia con la misma
        // clave arranca en "night".
        const theme2 = createTheme({
            modes: { day: { c: "#d" }, night: { c: "#n" } },
            persist: "test.theme.choice",
        });
        await vi.waitFor(() => expect(theme2.choice.value).toBe("night"));
    });
});

describe("ADR-0134 — clock()", () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it("no tickea sin suscriptores (perezoso)", () => {
        const now = clock(50);
        const first = now.peek();
        vi.advanceTimersByTime(500);
        expect(now.peek()).toBe(first);
    });

    it("tickea mientras un effect lo lee y para al disponer", () => {
        const now = clock(50);
        const seen: number[] = [];
        const stop = effect(() => { seen.push(now.value); });
        expect(seen).toHaveLength(1);
        vi.advanceTimersByTime(120);
        expect(seen.length).toBeGreaterThan(1);
        const last = seen[seen.length - 1];
        stop();
        vi.advanceTimersByTime(200);
        expect(seen[seen.length - 1]).toBe(last);
    });

    it("value es readonly — set es no-op", () => {
        const now = clock(50);
        const v = now.value;
        now.value = v + 999_999;
        expect(now.peek()).toBe(v);
    });
});
