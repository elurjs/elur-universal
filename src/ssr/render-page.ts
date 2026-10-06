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
import { NAV_STATE_VERSION } from "../router/types";
import type { SSRNavPayload } from "../adapters/ssr-resolver";
import type { UIResult } from "../ir/ui";
import type { PageMetadata } from "@elurjs/kit";

export type UniversalPageProps = {
    params: Record<string, string | string[]>;
    query: Record<string, string>;
    data?: unknown;
    router: Router;
};

export type UniversalPageModule = {
    default: (props: UniversalPageProps) => UIResult;
    /** Metadatos de `<head>` por página (title, description, canonical,
     *  openGraph…) — misma convención que las páginas kit. */
    generateMetadata?: (ctx: {
        params: Record<string, string | string[]>;
        searchParams: URLSearchParams;
        data?: unknown;
        request?: unknown;
    }) => PageMetadata | Promise<PageMetadata>;
};

export type UniversalLayoutModule = {
    default: (props: { children: UIResult; data?: unknown }) => UIResult;
};

export type RenderUniversalBodyResult =
    | {
        kind: "ok"; body: string; nav: SSRNavPayload; data: unknown;
        metadata?: PageMetadata;
        /** ADR-0131: reglas stateStyle — el caller las sirve en
         *  `<style data-elur-states>` dentro de <head>. */
        stateCss?: string;
    }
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
    const reconciler = createReconciler({
        ir: result.document,
        signals: result.signals,
        emit,
        idMap,
        idPrefix: "",
        handlers: {},
        keyFns: result.keyFns,
        factories: result.factories,
    });
    const rootId = reconciler.rootId;
    reconciler.dispose();
    for (const op of ops) app.apply(op);
    return rootId >= 0 ? app.serialize(rootId) : "";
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
    /** Request entrante — para page.data.ts loaders (kit) y
     *  cancelación del render si el cliente aborta (R3.6). */
    request?: {
        headers?: { get(name: string): string | null };
        signal?: { aborted: boolean };
    };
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
        v: NAV_STATE_VERSION,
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

    // R3.6: cancelación ligada al Request — si el cliente colgó mid-await
    // el render restante es trabajo muerto; se corta y se dispone.
    const aborted = () => opts.request?.signal?.aborted === true;

    try {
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
        let metadata: PageMetadata | undefined;
        let result: UIResult | null = null;
        const meta = record?.meta as
            | { dataPath?: string; layouts?: string[] }
            | undefined;

        if (record?.component) {
            const mod = (await record.component()) as UniversalPageModule;
            if (typeof mod.default !== "function") return { kind: "kit" };
            if (aborted()) return { kind: "not-found" };
            // UNA invocación de la factory por render (F11): cuando hay
            // dataPath el loader corre PRIMERO y la factory recibe data real
            // desde el inicio — antes un probe sin data + re-run la invocaban
            // dos veces (trabajo y side-effects duplicados).
            // Coste aceptado: una página KIT con dataPath ejecuta su loader
            // aquí y otra vez en el render de kit — se detecta por el tipo
            // de retorno solo tras invocar la factory.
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
            }
            if (aborted()) return { kind: "not-found" };
            // ctx incluye searchParams además de query: las páginas kit lo
            // consumen — así una factory kit llega a retornar su template
            // (y delegar) en vez de romper antes de la detección.
            result = await mod.default({
                params: top.match.params,
                query: top.match.query,
                data,
                searchParams: new URLSearchParams(
                    top.match.url.split("?")[1] ?? ""),
                router,
            } as UniversalPageProps);
            if (result != null && !isUIResult(result)) return { kind: "kit" };
            if (typeof mod.generateMetadata === "function") {
                metadata = await mod.generateMetadata({
                    params: top.match.params,
                    searchParams: new URLSearchParams(
                        top.match.url.split("?")[1] ?? ""),
                    data,
                    request: opts.request,
                });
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
            const reconciler = createReconciler({
                ir: result.document,
                signals: result.signals,
                emit,
                idMap,
                idPrefix: top.id + ":",
                handlers,
                keyFns: result.keyFns,
                factories: result.factories,
                screenRoot: true,
            });
            try {
                const rootId = reconciler.rootId;
                if (rootId >= 0) {
                    emit({ op: "insert-child", parentId: shellId, childId: rootId, index: stack.length - 1 });
                }
                // ADR-0032: payload nav autoritativo — el SSR conoce el stack real.
                emit({
                    op: "nav-replace", shellId: shellKey, fromId: "", toId: top.id,
                    depth: stack.length, v: NAV_STATE_VERSION,
                    stack: stack.map((e) => e.id),
                });
            } finally {
                reconciler.dispose();
            }
        }

        for (const op of ops) app.apply(op);
        return {
            kind: "ok", body: app.serialize(shellId), nav, data, metadata,
            stateCss: app.stateCss() || undefined,
        };
    } finally {
        // R3.6: dispose incondicional — un throw de factory/loader/importer
        // ya no fuga el router (suscripciones y effects de la request).
        router.dispose();
    }
}
