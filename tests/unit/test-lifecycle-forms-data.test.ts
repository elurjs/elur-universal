// Pruebas de Fase 2:
// - Ciclo de vida de pantallas (onMount, onEnter, onLeave) y señal appState
// - Loader universal en RouteRecord y Error Boundary por ruta (error + retry)
// - Formularios universales DOM-free (createForm, useField, validadores)
// - persisted() con .ready y .hydrated + preservación de detachedByTab en NavStackSnapshot

import { describe, it, expect } from "vitest";
import {
    signal,
    ui,
    createRouter,
    defineRoutes,
    defineShells,
    createScreenHost,
    onMount,
    onEnter,
    onLeave,
    appState,
    setAppState,
    createForm,
    useField,
    required,
    minLength,
    email,
    matchField,
    createStore,
    provide,
    inject,
    createInjectionKey,
    snapshotNavStack,
    restoreNavStack,
} from "../../src";

describe("Fase 2 — Ciclo de vida, loaders, error boundaries, formularios y snapshot de tabs", () => {
    it("onMount, onEnter y onLeave se ejecutan en orden al hacer push, back y pop", async () => {
        const events: string[] = [];

        const routes = defineRoutes([
            {
                path: "/",
                component: async () => ({
                    default: () => {
                        onMount(() => {
                            events.push("home:mount");
                            return () => events.push("home:unmount");
                        });
                        onEnter(() => {
                            events.push("home:enter");
                            return () => events.push("home:enter-cleanup");
                        });
                        onLeave(() => events.push("home:leave"));
                        return ui`<text>Home</text>`;
                    },
                }),
            },
            {
                path: "/perfil",
                component: async () => ({
                    default: () => {
                        onMount(() => {
                            events.push("perfil:mount");
                            return () => events.push("perfil:unmount");
                        });
                        onEnter(() => events.push("perfil:enter"));
                        onLeave(() => events.push("perfil:leave"));
                        return ui`<text>Perfil</text>`;
                    },
                }),
            },
        ]);

        const router = createRouter({ routes });
        const host = createScreenHost({
            router,
            routes,
            emit: () => { },
            handlers: {},
        });

        await router.push("/");
        await host.settled();
        expect(events).toEqual(["home:mount", "home:enter"]);

        await router.push("/perfil");
        await host.settled();
        expect(events).toEqual([
            "home:mount",
            "home:enter",
            "home:enter-cleanup",
            "home:leave",
            "perfil:mount",
            "perfil:enter",
        ]);

        await router.back();
        await host.settled();
        expect(events).toEqual([
            "home:mount",
            "home:enter",
            "home:enter-cleanup",
            "home:leave",
            "perfil:mount",
            "perfil:enter",
            "perfil:leave",
            "perfil:unmount",
            "home:enter",
        ]);

        host.dispose();
        expect(events).toContain("home:unmount");
    });

    it("appState cambia reactivamente con setAppState", () => {
        expect(appState.value).toBe("active");
        setAppState("background");
        expect(appState.value).toBe("background");
        setAppState("active");
        expect(appState.value).toBe("active");
    });

    it("loader universal en RouteRecord y error boundary por ruta montan y permiten retry", async () => {
        let shouldFail = true;
        const texts: string[] = [];

        const routes = defineRoutes([
            {
                path: "/datos/:id",
                loader: async ({ params }) => {
                    if (shouldFail) throw new Error("Fallo de red");
                    return { item: `Producto-${params.id}` };
                },
                error: ({ error, retry }) => {
                    const msg = error instanceof Error ? error.message : String(error);
                    return ui`
                        <column>
                            <text>${"ERROR:" + msg}</text>
                            <button @press=${retry}><text>Reintentar</text></button>
                        </column>
                    `;
                },
                component: async () => ({
                    default: (ctx: { data?: unknown }) => {
                        const d = ctx.data as { item: string };
                        return ui`<text>${"OK:" + d.item}</text>`;
                    },
                }),
            },
        ]);

        const router = createRouter({ routes });
        const handlers: Record<string, (e?: unknown) => void> = {};
        const host = createScreenHost({
            router,
            routes,
            handlers,
            onError: () => { },
            emit: (op) => {
                if (op.op === "update-text") texts.push(op.value);
            },
        });

        await router.push("/datos/99");
        await host.settled();
        expect(texts).toContain("ERROR:Fallo de red");

        shouldFail = false;
        const retryHandler = Object.keys(handlers)[0];
        handlers[retryHandler]!();
        await host.settled();
        expect(texts).toContain("OK:Producto-99");
        host.dispose();
    });

    it("createForm y useField reutilizan @elurjs/core/form (validadores, onInput universal y handleSubmit)", async () => {
        let submitted: Record<string, unknown> | null = null;
        const form = createForm(
            {
                correo: "",
                clave: "",
                confirmar: "",
                acepto: false,
            },
            {
                validateOn: "input",
                validators: {
                    correo: [required("Correo requerido"), email("Correo inválido")],
                    clave: [required("Clave requerida"), minLength(6, "Mínimo 6")],
                    confirmar: [matchField("clave", "No coinciden")],
                    acepto: [required("Debes aceptar")],
                },
            },
        );

        const submit = form.handleSubmit(async (vals) => {
            submitted = vals;
        });

        const correoField = useField(form, "correo");
        expect(form.isValid.value).toBe(true);
        expect(form.canSubmit.value).toBe(false);

        const okEmpty = await submit();
        expect(okEmpty).toBe(false);
        expect(correoField.error.value).toBe("Correo requerido");

        correoField.onInput({ data: { value: "invalido" } });
        expect(correoField.error.value).toBe("Correo inválido");

        correoField.onInput("deiver@elur.dev");
        expect(correoField.error.value).toBeNull();

        form.field("clave").onInput("123456");
        form.field("confirmar").onInput("123456");
        form.field("acepto").onChange(true);

        expect(form.dirty.value).toBe(true);
        expect(form.canSubmit.value).toBe(true);

        const okValid = await submit();
        expect(okValid).toBe(true);
        expect(submitted).toEqual({
            correo: "deiver@elur.dev",
            clave: "123456",
            confirmar: "123456",
            acepto: true,
        });
    });

    it("createStore y provide/inject de @elurjs/core funcionan en pantallas de ScreenHost", async () => {
        const ThemeKey = createInjectionKey<string>("theme");
        const store = createStore(
            { count: 1 },
            {
                name: "counter",
                actions: (s) => ({
                    inc() { s.count.value += 1; },
                }),
            },
        );
        store.inc();
        expect(store.count.value).toBe(2);

        let injectedTheme: string | undefined;
        const routes = defineRoutes([
            {
                path: "/",
                component: async () => ({
                    default: () => {
                        provide(ThemeKey, "oceano");
                        injectedTheme = inject(ThemeKey);
                        return ui`<text>${injectedTheme ?? ""}</text>`;
                    },
                }),
            },
        ]);
        const router = createRouter({ routes });
        const host = createScreenHost({ router, routes, emit: () => { }, handlers: {} });
        await router.push("/");
        await host.settled();
        expect(injectedTheme).toBe("oceano");
        host.dispose();
    });

    it("snapshotNavStack y restoreNavStack preservan los stacks detached de otras pestañas (tabs)", async () => {
        const shells = defineShells([
            {
                id: "main",
                kind: "tabs",
                tabs: [
                    { id: "home", label: "Inicio" },
                    { id: "explorar", label: "Explorar" },
                ],
            },
        ]);
        const routes = defineRoutes([
            { path: "/", shell: "main" },
            { path: "/detalle", shell: "main" },
            { path: "/explorar", shell: "main" },
        ]);

        const r1 = createRouter({ routes, shells });
        await r1.push("/");
        await r1.push("/detalle");
        r1.saveState({ scrollY: 120 });
        r1.setTab("explorar");

        const snap = snapshotNavStack(r1);
        expect(snap.activeTab).toBe("explorar");
        expect(snap.detachedByTab?.home).toHaveLength(2);
        expect(snap.detachedByTab?.home?.[1].url).toBe("/detalle");

        const r2 = createRouter({ routes, shells });
        await restoreNavStack(r2, snap);
        expect(r2.activeTab.value).toBe("explorar");
        r2.setTab("home");
        expect(r2.stack.value.map((e) => e.match.url)).toEqual(["/", "/detalle"]);
        expect(r2.restoredState.value).toEqual({ scrollY: 120 });
    });
});
