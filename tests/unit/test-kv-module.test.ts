// @vitest-environment jsdom
// @elurjs/kv — contrato end-to-end del segundo paquete de dominio:
// def validado, impl web auto-registrada (localStorage ausente en
// jsdom → Map en memoria, mismo wire), createKvStore contra el handle
// negociado, evento `changed` por handleId y semántica de liberación
// (ADR-0076/0079/0082).
import { describe, it, expect } from "vitest";
import { createWebModuleRuntime } from "../../src/native/webModule";
import { kvModuleDef, createKvStore, KV_MODULE } from "../../packages/kv/src/index";
import "../../packages/kv/src/web";

describe("@elurjs/kv — def", () => {
    it("declara hostObjects.store con métodos + evento changed", () => {
        expect(kvModuleDef.name).toBe("kv");
        const store = kvModuleDef.hostObjects!.store;
        expect(Object.keys(store.methods)).toEqual(["get", "set", "del", "keys"]);
        expect(store.events!.changed.class).toBe("discrete");
        expect(kvModuleDef.platforms).toContain("web");
        expect(kvModuleDef.fallback?.web).toBe("./src/web.ts");
    });
});

describe("@elurjs/kv — store real sobre el wire", () => {
    it("negotiate + createObject → store con backend memory", async () => {
        const rt = createWebModuleRuntime();
        const neg = await rt.negotiate({ required: [kvModuleDef] });
        expect(neg.ok).toBe(true);
        const store = await createKvStore(neg.handles[KV_MODULE]);
        expect(store).not.toBeNull();
        expect(["localStorage", "memory"]).toContain(store!.backend);
        await store!.release();
    });

    it("set/get/keys/del + evento changed filtrado por handleId", async () => {
        const rt = createWebModuleRuntime();
        const neg = await rt.negotiate({ required: [kvModuleDef] });
        const store = (await createKvStore(neg.handles[KV_MODULE]))!;
        const seen: Array<{ key?: unknown; value?: unknown }> = [];
        const off = store.onChanged((ev) => seen.push(ev));

        await store.set("k1", "v1");
        expect(await store.get("k1")).toBe("v1");
        expect(await store.get("k-missing")).toBeNull();
        await store.set("k2", "v2");
        expect((await store.keys()).sort()).toEqual(["k1", "k2"]);
        await store.del("k1");
        expect(await store.get("k1")).toBeNull();

        expect(seen.map((e) => e.key)).toEqual(["k1", "k2", "k1"]);
        expect(seen[2].value).toBeNull();
        off();
        await store.release();
    });

    it("release → invoke posterior rechaza (handle liberado)", async () => {
        const rt = createWebModuleRuntime();
        const neg = await rt.negotiate({ required: [kvModuleDef] });
        const store = (await createKvStore(neg.handles[KV_MODULE]))!;
        await store.release();
        // §7.4.2: release es idempotente — segunda liberación resuelve.
        await store.release();
        await expect(store.get("x")).rejects.toThrow(/liberado|expirado|handle/);
    });

    it("módulo ausente → createKvStore null (sentinel explícito)", async () => {
        const rt = createWebModuleRuntime();
        const neg = await rt.negotiate({ optional: [kvModuleDef] });
        // La impl web sí está registrada — un def DISTINTO sin impl
        // produce el sentinel; aquí validamos el fallback del paquete
        // con la entrada sentinel directamente.
        expect(neg.handles[KV_MODULE]).toBeDefined();
        const store = await createKvStore({
            status: "unavailable", reason: "capability", name: "kv",
        });
        expect(store).toBeNull();
    });
});
