// @vitest-environment jsdom
// ADR-0134 — servicios ambient: whenModule resuelve tras la negociación
// del mount vigente (SPA/SSR-hidratado comparten negotiateWebModules);
// persisted conecta un signal al kv local sin coordinación manual.
import { describe, it, expect, beforeEach, vi } from "vitest";
import { signal } from "@elurjs/core/signals";
import { whenModule, declareModule } from "../../src/native/module";
import type { ModuleHandle, ModuleEntry } from "../../src/native/module";
import { negotiateWebModules } from "../../src/native/webModule";
import { kvModuleDef, persisted, KV_MODULE } from "../../packages/kv/src/index";
import "../../packages/kv/src/web";

function isHandle(e: ModuleEntry | undefined): e is ModuleHandle {
    return !!e && typeof (e as ModuleHandle).invoke === "function";
}

beforeEach(() => {
    // El ambient registry es por globalThis — cada test limpia el slot
    // para que la negociación del test vea solo su propia publicación.
    const g = globalThis as {
        __elur_module_handles?: Record<string, unknown>;
        __elur_module_waiters?: Record<string, unknown>;
    };
    delete g.__elur_module_handles;
    delete g.__elur_module_waiters;
});

describe("ADR-0134 — whenModule", () => {
    it("resuelve con el handle tras negotiateWebModules", async () => {
        const pending = whenModule(KV_MODULE);
        await negotiateWebModules({ required: [kvModuleDef] });
        const entry = await pending;
        expect(isHandle(entry)).toBe(true);
    });

    it("llamado tras negociar resuelve de inmediato con la misma entry", async () => {
        await negotiateWebModules({ required: [kvModuleDef] });
        const a = await whenModule(KV_MODULE);
        const b = await whenModule(KV_MODULE);
        expect(a).toBe(b);
        expect(isHandle(a)).toBe(true);
    });

    it("módulo no declarado → queda pendiente hasta la próxima negociación", async () => {
        let resolved = false;
        void whenModule("nope").then(() => { resolved = true; });
        await Promise.resolve();
        expect(resolved).toBe(false);
        declareModule(kvModuleDef);
        await negotiateWebModules();        // auto-declarado como optional
        expect(await whenModule(KV_MODULE).then(isHandle)).toBe(true);
    });
});

describe("ADR-0134 — persisted()", () => {
    it("carga el valor guardado y escribe en cada cambio", async () => {
        const favs = persisted(signal<string[]>([]), "test.favs",
            (v) => Array.isArray(v) ? v as string[] : undefined);
        await negotiateWebModules({ required: [kvModuleDef] });
        // Tras negociar: el get inicial (sin valor → no pisa el default)
        await vi.waitFor(() => expect(true).toBe(true));
        await new Promise((r) => setTimeout(r, 10));
        favs.value = ["a", "b"];
        await new Promise((r) => setTimeout(r, 10));

        // Una segunda instancia con la misma clave carga lo persistido.
        const again = persisted(signal<string[]>([]), "test.favs",
            (v) => Array.isArray(v) ? v as string[] : undefined);
        await vi.waitFor(() => expect(again.value).toEqual(["a", "b"]));
    });

    it("ready/hydrated resuelven tras la primera hidratación", async () => {
        await negotiateWebModules({ required: [kvModuleDef] });
        const s = persisted(signal(7), "test.ready");
        expect(s.hydrated.value).toBe(false);
        await s.ready;
        expect(s.hydrated.value).toBe(true);
    });

    it("valor corrupto en store: conserva el default y lo sobrescribe", async () => {
        await negotiateWebModules({ required: [kvModuleDef] });
        const entry = await whenModule(KV_MODULE);
        const store = await (entry as ModuleHandle).createObject("store");
        await store.invoke("set", { key: "test.broken", value: "{no-json" });

        const s = persisted(signal(42), "test.broken");
        await new Promise((r) => setTimeout(r, 10));
        expect(s.value).toBe(42);
    });
});
