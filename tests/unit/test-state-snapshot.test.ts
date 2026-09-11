// Tests de contrato §19 #3 y #4:
//   #3: Pop con stateSnapshot restaura scroll/signals/estado
//   #4: Cambio de tab preserva estado (detach, no destroy)

import { describe, it, expect, beforeEach } from "vitest";
import { createRouter, defineRoutes, defineShells, resetEntryCounter } from "../../src/router";

// ── Adapter nulo para tests ──
function nullAdapter() {
    return {
        start: () => { },
        onCommit: () => { },
        revert: () => { },
        dispose: () => { },
    };
}

describe("Contrato #3: Pop con stateSnapshot restaura estado", () => {
    beforeEach(() => resetEntryCounter());

    it("saveState guarda el snapshot en el entry actual", async () => {
        const routes = defineRoutes([
            { path: "/" },
            { path: "/items" },
            { path: "/items/:id", parent: "/items" },
        ]);
        const router = createRouter({ routes });
        router.connect(nullAdapter());

        await router.push("/");
        await router.push("/items/42");

        // Guardar estado antes de salir (scroll position, form state, etc.)
        router.saveState({ scrollY: 350, formInput: "hello", selectedRow: 2 });

        const stack = router.stack.value;
        const topEntry = stack[stack.length - 1];
        expect(topEntry.stateSnapshot).toEqual({
            scrollY: 350,
            formInput: "hello",
            selectedRow: 2,
        });
    });

    it("pop restaura el stateSnapshot del entry al que volvemos", async () => {
        const routes = defineRoutes([
            { path: "/" },
            { path: "/items" },
            { path: "/items/:id", parent: "/items" },
        ]);
        const router = createRouter({ routes });
        router.connect(nullAdapter());

        await router.push("/");
        await router.push("/items");

        // Guardar estado en /items (scroll position = 200)
        router.saveState({ scrollY: 200 });

        await router.push("/items/42");

        // Estamos en /items/42, el stack es [/, /items, /items/42]
        expect(router.current.value?.path).toBe("/items/:id");
        expect(router.stack.value.length).toBe(3);

        // pop → vuelve a /items con su stateSnapshot
        const popped = await router.pop();
        expect(popped).toBe(true);
        expect(router.current.value?.path).toBe("/items");

        // El stateSnapshot debe estar restaurado
        expect(router.restoredState.value).toEqual({ scrollY: 200 });
    });

    it("pop sin stateSnapshot retorna null en restoredState", async () => {
        const routes = defineRoutes([
            { path: "/" },
            { path: "/items" },
            { path: "/items/:id", parent: "/items" },
        ]);
        const router = createRouter({ routes });
        router.connect(nullAdapter());

        await router.push("/");
        await router.push("/items");
        await router.push("/items/42");

        // No guardamos stateSnapshot en /items
        await router.pop();

        expect(router.restoredState.value).toBeNull();
    });

    it("stateSnapshot preserva tipos complejos (objetos, arrays)", async () => {
        const routes = defineRoutes([
            { path: "/" },
            { path: "/list" },
        ]);
        const router = createRouter({ routes });
        router.connect(nullAdapter());

        await router.push("/");
        const complexState = {
            scrollY: 100,
            selectedIds: [1, 3, 5],
            filter: { category: "books", sort: "desc" },
            formData: { name: "test", email: "t@t.com" },
        };
        router.saveState(complexState);

        await router.push("/list");
        await router.pop();

        expect(router.restoredState.value).toEqual(complexState);
    });

    it("múltiples pops restauran snapshots en orden correcto", async () => {
        const routes = defineRoutes([
            { path: "/" },
            { path: "/a" },
            { path: "/b" },
            { path: "/c" },
        ]);
        const router = createRouter({ routes });
        router.connect(nullAdapter());

        await router.push("/");
        router.saveState({ step: "home" });
        await router.push("/a");
        router.saveState({ step: "a" });
        await router.push("/b");
        router.saveState({ step: "b" });
        await router.push("/c");

        expect(router.current.value?.path).toBe("/c");

        // pop c → b (restaura "b")
        await router.pop();
        expect(router.restoredState.value).toEqual({ step: "b" });

        // pop b → a (restaura "a")
        await router.pop();
        expect(router.restoredState.value).toEqual({ step: "a" });

        // pop a → home (restaura "home")
        await router.pop();
        expect(router.restoredState.value).toEqual({ step: "home" });
    });

    it("push resetea restoredState a null (no hay estado que restaurar en forward)", async () => {
        const routes = defineRoutes([
            { path: "/" },
            { path: "/items" },
            { path: "/items/:id", parent: "/items" },
        ]);
        const router = createRouter({ routes });
        router.connect(nullAdapter());

        await router.push("/");
        router.saveState({ scrollY: 100 });
        await router.push("/items");

        // pop restaura el snapshot
        await router.pop();
        expect(router.restoredState.value).toEqual({ scrollY: 100 });

        // push forward → restoredState debe ser null (no hay restauración en forward)
        await router.push("/items");
        expect(router.restoredState.value).toBeNull();
    });

    it("replace resetea restoredState a null", async () => {
        const routes = defineRoutes([
            { path: "/" },
            { path: "/items" },
            { path: "/items/:id", parent: "/items" },
        ]);
        const router = createRouter({ routes });
        router.connect(nullAdapter());

        await router.push("/");
        router.saveState({ scrollY: 200 });
        await router.push("/items");
        await router.pop();
        expect(router.restoredState.value).toEqual({ scrollY: 200 });

        // replace → restoredState debe ser null
        await router.replace("/items");
        expect(router.restoredState.value).toBeNull();
    });
});

describe("Contrato #4: Cambio de tab preserva estado (detach, no destroy)", () => {
    beforeEach(() => resetEntryCounter());

    it("setTab preserva el entry del tab saliente (detach)", async () => {
        const routes = defineRoutes([
            { path: "/", shell: "main-tabs" },
            { path: "/items", shell: "main-tabs" },
            { path: "/settings", shell: "main-tabs" },
        ]);
        const shells = defineShells([
            {
                id: "main-tabs",
                kind: "tabs",
                tabs: [
                    { id: "home", label: "Inicio" },
                    { id: "items", label: "Items" },
                    { id: "settings", label: "Settings" },
                ],
            },
        ]);
        const router = createRouter({ routes, shells });
        router.connect(nullAdapter());

        // Ir a /items (tab items)
        await router.push("/items");
        expect(router.activeTab.value).toBe("items");

        // Guardar estado (scroll, selección, etc.)
        router.saveState({ scrollY: 500, selectedItem: 42 });

        // Cambiar a tab settings
        router.setTab("settings");
        expect(router.activeTab.value).toBe("settings");

        // El estado del tab items fue preservado (detach, no destroy)
        // Volver a tab items
        router.setTab("items");
        expect(router.activeTab.value).toBe("items");

        // El stateSnapshot debe estar restaurado
        expect(router.restoredState.value).toEqual({ scrollY: 500, selectedItem: 42 });
    });

    it("cambiar de tab y volver restaura la misma ruta", async () => {
        const routes = defineRoutes([
            { path: "/", shell: "main-tabs" },
            { path: "/items", shell: "main-tabs" },
            { path: "/settings", shell: "main-tabs" },
        ]);
        const shells = defineShells([
            {
                id: "main-tabs",
                kind: "tabs",
                tabs: [
                    { id: "home", label: "Inicio" },
                    { id: "items", label: "Items" },
                    { id: "settings", label: "Settings" },
                ],
            },
        ]);
        const router = createRouter({ routes, shells });
        router.connect(nullAdapter());

        await router.push("/items");
        const itemsPath = router.current.value?.path;
        expect(itemsPath).toBe("/items");

        router.setTab("settings");
        expect(router.current.value?.path).not.toBe("/items");

        router.setTab("items");
        expect(router.current.value?.path).toBe("/items");
    });

    it("detach preserva el entry id (no crea uno nuevo)", async () => {
        const routes = defineRoutes([
            { path: "/", shell: "main-tabs" },
            { path: "/items", shell: "main-tabs" },
        ]);
        const shells = defineShells([
            {
                id: "main-tabs",
                kind: "tabs",
                tabs: [
                    { id: "home", label: "Inicio" },
                    { id: "items", label: "Items" },
                ],
            },
        ]);
        const router = createRouter({ routes, shells });
        router.connect(nullAdapter());

        await router.push("/items");
        const itemsEntryId = router.stack.value[0]?.id;

        router.setTab("home");
        router.setTab("items");

        // El entry id debe ser el mismo (detach preserva, no recrea)
        const restoredEntryId = router.stack.value[0]?.id;
        expect(restoredEntryId).toBe(itemsEntryId);
    });

    it("tres tabs: cada una preserva su estado independientemente", async () => {
        const routes = defineRoutes([
            { path: "/", shell: "main-tabs" },
            { path: "/items", shell: "main-tabs" },
            { path: "/settings", shell: "main-tabs" },
        ]);
        const shells = defineShells([
            {
                id: "main-tabs",
                kind: "tabs",
                tabs: [
                    { id: "home", label: "Inicio" },
                    { id: "items", label: "Items" },
                    { id: "settings", label: "Settings" },
                ],
            },
        ]);
        const router = createRouter({ routes, shells });
        router.connect(nullAdapter());

        // Tab home: guardar estado
        await router.push("/");
        router.saveState({ tab: "home", scroll: 10 });

        // Tab items: guardar estado
        router.setTab("items");
        await router.push("/items");
        router.saveState({ tab: "items", scroll: 20 });

        // Tab settings: guardar estado
        router.setTab("settings");
        await router.push("/settings");
        router.saveState({ tab: "settings", scroll: 30 });

        // Volver a items → restaura su estado
        router.setTab("items");
        expect(router.restoredState.value).toEqual({ tab: "items", scroll: 20 });

        // Volver a home → restaura su estado
        router.setTab("home");
        expect(router.restoredState.value).toEqual({ tab: "home", scroll: 10 });

        // Volver a settings → restaura su estado
        router.setTab("settings");
        expect(router.restoredState.value).toEqual({ tab: "settings", scroll: 30 });
    });
});
