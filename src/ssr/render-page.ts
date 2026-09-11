// Render SSR universal — página `ui`` → IR → reconciler → ops → HTML.
// DOM-free: corre en Node (kit) y es aplicable a cualquier host SSR.
// Páginas que devuelven ElurTemplate (`html`` de kit) → {kind:"kit"}
// para que el handler las delegue a `renderPage` de kit (convivencia).
//
// INVARIANTE DE ADOPCIÓN (ADR-0019): el HTML lleva data-elur-id = id
// numérico del Display List. El cliente hidrata re-corriendo el MISMO
// reconciler con el MISMO idMap/idPrefix — los ids solo coinciden si la
// secuencia de ops aquí es idéntica a la del cliente (screen-host):
//   1. toId("shell-main") → id 1
//   2. ops del shell (create/update-props/insert)
//   3. reconciler de la pantalla top con idPrefix = entry.id + ":"
//   4. insert-child del root de la pantalla + nav-replace
// Cualquier divergencia de orden rompe la adopción (degrada a create).

import type { Router } from "../router";
import { resolveLive } from "../adapters/ssr-resolver";
import { createIdMap, toId, type DisplayOp } from "../transport/format";
import { createReconciler } from "../reconciler/reconciler";
import { createHtmlApplicator } from "./html-applicator";
import type { RouteRecord, ShellDef } from "../router/types";
import type { SSRNavPayload } from "../adapters/ssr-resolver";
import type { UIResult } from "../ir/ui";

export type UniversalPageProps = {
    params: Record<string, string | string[]>;
    query: Record<string, string>;
    data?: unknown;
    router: Router;
};

export type UniversalPageModule = {
    default: (props: UniversalPageProps) => UIResult;
};

export type UniversalLayoutModule = {
    default: (props: { children: UIResult; data?: unknown }) => UIResult;
};

export type RenderUniversalBodyResult =
    | { kind: "ok"; body: string; nav: SSRNavPayload; data: unknown }
    | { kind: "kit" }
    | { kind: "redirect"; url: string; status: number }
    | { kind: "not-found" };

/** UIResult = {document: IRDocument} — ElurTemplate de kit lleva
 * `__isElurTemplate`. Cualquier otro retorno también delega a kit. */
export function isUIResult(r: unknown): r is UIResult {
    const doc = (r as UIResult | null)?.document;
    return typeof doc?.root?.type === "string";
}

/** UIResult standalone → fragmento HTML (loading fallbacks de streaming:
 * no llevan shell ni nav-state — el boundary los reemplaza enteros). */
export function renderUIResultFragment(result: UIResult): string {
    const app = createHtmlApplicator();
    const ops: DisplayOp[] = [];
    const emit = (op: DisplayOp) => { ops.push(op); };
    const idMap = createIdMap();
    const sizeBefore = idMap.size;
    const reconciler = createReconciler({
        ir: result.document,
        signals: result.signals,
        emit,
        idMap,
        idPrefix: "",
        handlers: {},
        keyFns: result.keyFns,
    });
    const rootKey = result.document.root.id ?? `auto-${sizeBefore + 1}`;
    const rootId = idMap.get(rootKey);
    reconciler.dispose();
    for (const op of ops) app.apply(op);
    return rootId !== undefined ? app.serialize(rootId) : "";
}

/**
 * Resuelve la request, renderiza la pantalla TOP del stack a HTML y
 * retorna body + payload de navegación + data del loader (para
 * `elur-data` — la hidratación llama al factory con la misma data).
 *
 * Screens anteriores del stack NO se serializan (semántica SPA: se
 * recrean lazy al pop). El nav payload lleva el stack completo para
 * que el router cliente arranque con el mismo estado.
 */
export async function renderUniversalBody(opts: {
    url: string;
    routes: RouteRecord[];
    shells?: ShellDef[];
    shellId?: string;
    /** Loader de módulos (kit: native import; tests: fake). */
    importer?: (path: string) => Promise<unknown>;
    /** Request entrante — para page.data.ts loaders (kit). */
    request?: { headers?: { get(name: string): string | null } };
}): Promise<RenderUniversalBodyResult> {
    const importer = opts.importer ?? ((p: string) => import(/* @vite-ignore */ p));
    const shells = opts.shells ?? [];
    const shellKey = opts.shellId ?? "main";

    const resolved = await resolveLive(opts.url, opts.routes, shells);
    if (resolved.kind !== "ok") return resolved;
    const router = resolved.router;
    const current = router.current.value!;
    const stack = router.stack.value;

    const top = stack[stack.length - 1];
    const record = opts.routes.find((r) => r.path === current.path);

    const nav: SSRNavPayload = {
        stack: stack.map((e) => ({ id: e.id, path: e.match.path, url: e.match.url })),
        current: {
            path: current.path, url: current.url,
            params: current.params, query: current.query,
        },
        activeShell: router.activeShell.value,
        activeTab: router.activeTab.value,
    };

    const app = createHtmlApplicator();
    const ops: DisplayOp[] = [];
    const emit = (op: DisplayOp) => { ops.push(op); };
    const handlers: Record<string, (e?: unknown) => void> = {};

    // Secuencia idéntica a screen-host: shell primero (id=1).
    const idMap = createIdMap();
    const shellId = toId(idMap, `shell-${shellKey}`);
    const shellDef = shells.find((s) => s.id === shellKey);
    emit({ op: "create-node", id: shellId, type: "shell" });
    if (shellDef) {
        emit({ op: "update-props", id: shellId, changedProps: { shell: shellDef } });
    }
    emit({ op: "insert-child", parentId: 0, childId: shellId, index: 0 });

    // Loader data (kit page.data.ts) + layouts (kit layout.ts universal).
    let data: unknown;
    let result: UIResult | null = null;
    const meta = record?.meta as
        | { dataPath?: string; layouts?: string[] }
        | undefined;

    if (record?.component) {
        const mod = (await record.component()) as UniversalPageModule;
        if (typeof mod.default !== "function") return { kind: "kit" };
        // Probe sin data: distingue UIResult de ElurTemplate ANTES de
        // correr el loader — una página kit delega y kit re-corre su
        // propio loader (correrlo aquí sería doble trabajo). Una factory
        // universal que exige data lanza en el probe → se reintenta tras
        // el loader.
        try {
            result = await mod.default({
                params: top.match.params,
                query: top.match.query,
                // ctx de kit usa searchParams — lo pasa también el probe
                // para que una página kit no rompa antes de detectarse.
                searchParams: new URLSearchParams(
                    top.match.url.split("?")[1] ?? ""),
                router,
            } as UniversalPageProps);
        } catch (e) {
            if (!meta?.dataPath) throw e;
        }
        if (result != null && !isUIResult(result)) return { kind: "kit" };
        if (meta?.dataPath) {
            const dmod = (await importer(meta.dataPath)) as {
                load?: (a: unknown) => Promise<unknown>;
            };
            if (dmod.load) {
                data = await dmod.load({
                    params: top.match.params,
                    searchParams: new URLSearchParams(top.match.url.split("?")[1] ?? ""),
                    request: opts.request,
                });
            }
            // Re-run con la data real del loader (el probe usó undefined).
            result = await mod.default({
                params: top.match.params,
                query: top.match.query,
                data,
                router,
            });
            if (result != null && !isUIResult(result)) return { kind: "kit" };
        }
        // Kit compone layouts de dentro hacia fuera: el último del array
        // envuelve primero la página → layouts[0] queda más externo.
        const layoutPaths = meta?.layouts ?? [];
        for (let i = layoutPaths.length - 1; i >= 0; i--) {
            const lmod = (await importer(layoutPaths[i])) as UniversalLayoutModule;
            if (lmod.default && result) {
                result = lmod.default({ children: result, data });
            }
        }
    }

    if (result) {
        for (const [n, fn] of Object.entries(result.handlers)) handlers[n] = fn;
        // El root auto-id usa idMap.size ANTES del reconcile (mismo
        // cálculo que screen-host — la captura post-hoc rompe el id).
        const sizeBefore = idMap.size;
        const reconciler = createReconciler({
            ir: result.document,
            signals: result.signals,
            emit,
            idMap,
            idPrefix: top.id + ":",
            handlers,
            keyFns: result.keyFns,
        });
        const rootKey = result.document.root.id
            ? top.id + ":" + result.document.root.id
            : `auto-${sizeBefore + 1}`;
        const rootId = idMap.get(rootKey);
        if (rootId !== undefined) {
            emit({ op: "insert-child", parentId: shellId, childId: rootId, index: stack.length - 1 });
        }
        emit({ op: "nav-replace", shellId: shellKey, fromId: "", toId: top.id });
        reconciler.dispose();
    }

    for (const op of ops) app.apply(op);
    router.dispose();

    return { kind: "ok", body: app.serialize(shellId), nav, data };
}
