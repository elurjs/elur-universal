// Router Universal — Tests del router (push/pop/replace/guards/redirects/stack)
import { describe, it, expect, beforeEach } from "vitest";
import { createRouter, defineRoutes, resetEntryCounter } from "../../src/router";
import type { HistoryAdapter, NavExecutor, RouteRecord, ShellDef } from "../../src/router/types";

const testRoutes: RouteRecord[] = [
    { path: "/", shell: "main-tabs" },
    { path: "/items", shell: "main-tabs" },
    { path: "/items/:id", parent: "/" },
    { path: "/settings", shell: "main-tabs" },
    { path: "/login" },
    { path: "*", redirect: "/" },
];

const testShells: ShellDef[] = [
    {
        id: "main-tabs",
        kind: "tabs",
        tabs: [
            { id: "home", label: "Inicio" },
            { id: "settings", label: "Ajustes" },
        ],
    },
];

// Mock adapter que no hace nada (para tests puros)
function nullAdapter(): HistoryAdapter {
    return {
        start: () => { },
        onCommit: () => { },
        revert: () => { },
        dispose: () => { },
    };
}

// Mock executor que registra las ops
function recordingExecutor(): NavExecutor & { ops: any[]; shells: ShellDef[] } {
    const ops: any[] = [];
    const shells: ShellDef[] = [];
    return {
        ops,
        shells,
        applyNav(op) { ops.push(op); },
        mountShell(shell) { shells.push(shell); },
    };
}

beforeEach(() => {
    resetEntryCounter();
});

describe("Router — push/pop/replace", () => {
    it("push muta current y stack", async () => {
        const router = createRouter({ routes: testRoutes, shells: testShells });
        router.connect(nullAdapter());

        await router.push("/items/42");

        expect(router.current.value?.path).toBe("/items/:id");
        expect(router.current.value?.params.id).toBe("42");
        // /items/:id tiene parent: "/" → stack sintetico [/, /items/42]
        expect(router.stack.value.length).toBe(2);
        expect(router.canPop.value).toBe(true);
    });

    it("push acumula en el stack", async () => {
        const router = createRouter({ routes: testRoutes, shells: testShells });
        router.connect(nullAdapter());

        await router.push("/");
        await router.push("/items/42");

        expect(router.stack.value.length).toBe(2);
        expect(router.canPop.value).toBe(true);
        expect(router.current.value?.path).toBe("/items/:id");
    });

    it("pop reduce el stack y restaura current", async () => {
        const router = createRouter({ routes: testRoutes, shells: testShells });
        router.connect(nullAdapter());

        await router.push("/");
        await router.push("/items/42");
        expect(router.canPop.value).toBe(true);

        const result = await router.pop();
        expect(result).toBe(true);
        expect(router.stack.value.length).toBe(1);
        expect(router.current.value?.path).toBe("/");
        expect(router.canPop.value).toBe(false);
    });

    it("pop con stack de 1 entry retorna false", async () => {
        const router = createRouter({ routes: testRoutes, shells: testShells });
        router.connect(nullAdapter());

        // / no tiene parent → stack de 1 solo entry
        await router.push("/");
        const result = await router.pop();
        expect(result).toBe(false);
    });

    it("replace sustituye el entry actual", async () => {
        const router = createRouter({ routes: testRoutes, shells: testShells });
        router.connect(nullAdapter());

        await router.push("/");
        await router.push("/items/42");
        await router.replace("/settings");

        expect(router.stack.value.length).toBe(2);
        expect(router.current.value?.path).toBe("/settings");
    });
});

describe("Router — back universal", () => {
    it("back llama a pop cuando canPop es true", async () => {
        const router = createRouter({ routes: testRoutes, shells: testShells });
        router.connect(nullAdapter());

        await router.push("/");
        await router.push("/items/42");

        const result = await router.back();
        expect(result).toBe(true);
        expect(router.current.value?.path).toBe("/");
    });

    it("back retorna false cuando no hay a donde volver", async () => {
        const router = createRouter({ routes: testRoutes, shells: testShells });
        router.connect(nullAdapter());

        await router.push("/");
        const result = await router.back();
        expect(result).toBe(false);
    });
});

describe("Router — guards", () => {
    it("beforeEach global cancela navegacion", async () => {
        const router = createRouter({ routes: testRoutes, shells: testShells });
        router.connect(nullAdapter());
        router.beforeEach(() => false);

        await router.push("/items/42");
        expect(router.current.value).toBe(null);
    });

    it("beforeEach global permite navegacion", async () => {
        const router = createRouter({ routes: testRoutes, shells: testShells });
        router.connect(nullAdapter());
        router.beforeEach(() => true);

        await router.push("/items/42");
        expect(router.current.value?.path).toBe("/items/:id");
    });

    it("beforeEach con redirect", async () => {
        const router = createRouter({ routes: testRoutes, shells: testShells });
        router.connect(nullAdapter());
        router.beforeEach(({ to }) => {
            if (to.path === "/items/:id") return { redirect: "/login" };
            return true;
        });

        await router.push("/items/42");
        expect(router.current.value?.path).toBe("/login");
    });

    it("beforeEnter por ruta cancela", async () => {
        const routesWithGuard: RouteRecord[] = [
            ...testRoutes,
            { path: "/admin", beforeEnter: () => false },
        ];
        const router = createRouter({ routes: routesWithGuard, shells: testShells });
        router.connect(nullAdapter());

        await router.push("/admin");
        expect(router.current.value).toBe(null);
    });

    it("guard async se respeta", async () => {
        const router = createRouter({ routes: testRoutes, shells: testShells });
        router.connect(nullAdapter());
        router.beforeEach(async () => {
            await new Promise((r) => setTimeout(r, 10));
            return true;
        });

        await router.push("/items/42");
        expect(router.current.value?.path).toBe("/items/:id");
    });
});

describe("Router — redirects declarativos", () => {
    it("redirect en la tabla redirige", async () => {
        const router = createRouter({ routes: testRoutes, shells: testShells });
        router.connect(nullAdapter());

        await router.push("/nonexistent");
        expect(router.current.value?.path).toBe("/");
    });
});

describe("Router — stack sintetico (deep link)", () => {
    it("deep link construye stack con parent", async () => {
        const router = createRouter({ routes: testRoutes, shells: testShells });
        router.connect(nullAdapter());

        // Deep link directo a /items/42 → stack sintetico: [/, /items/42]
        await router.push("/items/42");
        expect(router.stack.value.length).toBe(2);
        expect(router.stack.value[0].match.path).toBe("/");
        expect(router.stack.value[1].match.path).toBe("/items/:id");
        expect(router.canPop.value).toBe(true);

        // Back llega al parent
        await router.back();
        expect(router.current.value?.path).toBe("/");
    });
});

describe("Router — resolve e isActive", () => {
    it("resolve hace matching sin navegar", async () => {
        const router = createRouter({ routes: testRoutes, shells: testShells });
        router.connect(nullAdapter());

        const match = router.resolve("/items/42");
        expect(match?.path).toBe("/items/:id");
        expect(match?.params.id).toBe("42");
        expect(router.current.value).toBe(null); // no navego
    });

    it("isActive detecta ruta activa", async () => {
        const router = createRouter({ routes: testRoutes, shells: testShells });
        router.connect(nullAdapter());

        await router.push("/items/42");
        expect(router.isActive("/items/:id")).toBe(true);
        expect(router.isActive("/items")).toBe(true); // match parcial
        expect(router.isActive("/settings")).toBe(false);
    });
});

describe("Router — shells y tabs", () => {
    it("push activa el shell de la ruta", async () => {
        const router = createRouter({ routes: testRoutes, shells: testShells });
        router.connect(nullAdapter());

        await router.push("/");
        expect(router.activeShell.value).toBe("main-tabs");
    });

    it("setTab cambia el tab activo", async () => {
        const router = createRouter({ routes: testRoutes, shells: testShells });
        router.connect(nullAdapter());

        await router.push("/");
        expect(router.activeTab.value).toBe("home"); // primer tab por defecto

        router.setTab("settings");
        expect(router.activeTab.value).toBe("settings");
    });

    it("setTab ignora tab inexistente", async () => {
        const router = createRouter({ routes: testRoutes, shells: testShells });
        router.connect(nullAdapter());

        await router.push("/");
        router.setTab("nonexistent");
        expect(router.activeTab.value).toBe("home");
    });

    it("setExecutor monta los shells", async () => {
        const router = createRouter({ routes: testRoutes, shells: testShells });
        const exec = recordingExecutor();
        router.setExecutor(exec);

        expect(exec.shells.length).toBe(1);
        expect(exec.shells[0].id).toBe("main-tabs");
    });
});

describe("Router — anti-race", () => {
    it("navegacion nueva aborta la async anterior", async () => {
        const router = createRouter({ routes: testRoutes, shells: testShells });
        router.connect(nullAdapter());

        // Guard lento para /items/:id
        router.beforeEach(async ({ to }) => {
            if (to.path === "/items/:id") {
                await new Promise((r) => setTimeout(r, 50));
            }
            return true;
        });

        // Navegacion 1 (lenta)
        const p1 = router.push("/items/42");
        // Navegacion 2 (rapida, aborta la 1)
        await router.push("/settings");

        await p1;

        // La ultima navegacion gana
        expect(router.current.value?.path).toBe("/settings");
    });
});

describe("Router — defineRoutes validacion", () => {
    it("detecta rutas duplicadas", () => {
        expect(() =>
            defineRoutes([
                { path: "/items" },
                { path: "/items" },
            ]),
        ).toThrow(/duplicada/);
    });

    it("detecta wildcard no final", () => {
        expect(() =>
            defineRoutes([
                { path: "/*/items" },
            ]),
        ).toThrow(/segmento final/);
    });
});

describe("Router — adapter onCommit", () => {
    it("onCommit se llama en push", async () => {
        const commits: any[] = [];
        const adapter: HistoryAdapter = {
            start: () => { },
            onCommit: (entry, action) => commits.push({ entry, action }),
            revert: () => { },
            dispose: () => { },
        };

        const router = createRouter({ routes: testRoutes, shells: testShells });
        router.connect(adapter);

        await router.push("/items/42");
        expect(commits.length).toBeGreaterThan(0);
        expect(commits[commits.length - 1].action).toBe("push");
    });

    it("onCommit se llama en pop", async () => {
        const commits: any[] = [];
        const adapter: HistoryAdapter = {
            start: () => { },
            onCommit: (entry, action) => commits.push({ entry, action }),
            revert: () => { },
            dispose: () => { },
        };

        const router = createRouter({ routes: testRoutes, shells: testShells });
        router.connect(adapter);

        await router.push("/");
        await router.push("/items/42");
        await router.pop();

        const lastCommit = commits[commits.length - 1];
        expect(lastCommit.action).toBe("pop");
    });
});
