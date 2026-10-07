// SSR resolver — usa router-core para resolver una request en servidor
// 1. Kit recibe /items/42 → router-core resuelve match
// 2. Guards (redirect → 302 real)
// 3. Retorna el payload de navegacion para hidratacion

import { createRouter, defineRoutes } from "../router";
import { NAV_STATE_MIN_VERSION, NAV_STATE_VERSION } from "../router/types";
import type { RouteRecord, ShellDef } from "../router/types";

export type SSrResolveResult =
    | { kind: "ok"; url: string; nav: SSRNavPayload }
    | { kind: "redirect"; url: string; status: number }
    | { kind: "not-found" };

export type SSRNavPayload = {
    /** NAV_STATE_VERSION — el cliente valida antes de re-sembrar el
     *  stack (V10): un payload de otra build degrada a mount fresco,
     *  nunca hidrata un stack con forma incompatible. */
    v: number;
    stack: Array<{ id: string; path: string; url: string }>;
    current: { path: string; url: string; params: Record<string, string | string[]>; query: Record<string, string> } | null;
    activeShell: string | null;
    activeTab: string | null;
};

/**
 * Resuelve una request en servidor usando router-core.
 *
 * @param url URL de la request (pathname + query)
 * @param routes Tabla universal de rutas
 * @param shells Shells declarados
 * @returns Resultado: ok con payload, redirect (302), o not-found
 */
/**
 * Resolución compartida: resolveSSR (payload) y renderUniversalBody
 * (router vivo para render) usan la misma secuencia.
 *
 * Ids deterministas por request: el entry.id es el idPrefix del
 * reconciler → los data-elur-id del HTML deben coincidir con los que el
 * cliente regenerará al hidratar (ADR-0019). Cada router numera sus
 * entries con contador propio (entry-1..N) — dos requests concurrentes
 * no comparten numeración (F11). La navegación inicial se AWAITA de
 * verdad: un guard asíncrono lento ya no cae a not-found por un
 * setTimeout(0) que vencía antes que el guard.
 */
export async function resolveLive(
    url: string,
    routes: RouteRecord[],
    shells: ShellDef[] = [],
): Promise<
    | { kind: "ok"; router: import("../router").Router }
    | { kind: "redirect"; url: string; status: number }
    | { kind: "not-found" }
> {
    const router = createRouter({
        routes: defineRoutes(routes),
        shells,
    });

    // La request ES el push inicial — awaited: la promesa resuelve tras
    // la cadena de guards completa (incl. redirects internos del bucle).
    // Sin adapter: en SSR no hay history que sincronizar ni intents que
    // encolar; commitNavigation notifica a adapter=null → no-op.
    await router.push(url);

    const current = router.current.value;

    if (!current) {
        router.dispose();
        return { kind: "not-found" };
    }

    // Si la URL final difiere de la pedida, fue un redirect (declarativo o guard)
    const requestedPath = url.split("?")[0];
    const finalPath = current.url.split("?")[0];
    if (finalPath !== requestedPath) {
        router.dispose();
        return { kind: "redirect", url: current.url, status: 302 };
    }

    return { kind: "ok", router };
}

export async function resolveSSR(
    url: string,
    routes: RouteRecord[],
    shells: ShellDef[] = [],
): Promise<SSrResolveResult> {
    const resolved = await resolveLive(url, routes, shells);
    if (resolved.kind !== "ok") return resolved;
    const router = resolved.router;
    const current = router.current.value!;

    const payload: SSRNavPayload = {
        v: NAV_STATE_VERSION,
        stack: router.stack.value.map((e) => ({
            id: e.id,
            path: e.match.path,
            url: e.match.url,
        })),
        current: {
            path: current.path,
            url: current.url,
            params: current.params,
            query: current.query,
        },
        activeShell: router.activeShell.value,
        activeTab: router.activeTab.value,
    };

    router.dispose();
    return { kind: "ok", url: current.url, nav: payload };
}

/**
 * JSON apto para incrustar dentro de un bloque <script> — sea
 * application/json o código ejecutable. Escapa `<`, `>`, `&`, U+2028 y
 * U+2029 como \uXXXX: sigue siendo JSON/JS válido pero el contenido no
 * puede cerrar el bloque (`</script>`) ni abrir otro. Obligatorio en todo
 * dato controlado por la URL o por la app (F10).
 */
export function escapeJsonForScript(json: string): string {
    return json.replace(/[<>&\u2028\u2029]/g, (c) =>
        `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

/**
 * Destino de redirect seguro para `Location` / `window.location.href=`.
 * Permite http(s) absolutos, protocol-relative (`//host`) y rutas
 * relativas; rechaza cualquier otro esquema (`javascript:`, `data:`,
 * `vbscript:`…) — un redirect con esquema ejecutable inyectado en un
 * <script> de streaming sería XSS servido por el propio servidor (F10/R3.5).
 * Rechaza también caracteres de control/espacios: `java\tscript:` no debe
 * esquivar el chequeo ni romper headers.
 * DOM-free: sin `URL` (ausente en QuickJS) — el esquema se extrae a mano.
 */
export function sanitizeRedirectUrl(url: string): string | null {
    if (/[\u0000-\u0020\u007F]/.test(url)) return null;
    const scheme = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(url)?.[1]?.toLowerCase();
    if (scheme && scheme !== "http" && scheme !== "https") return null;
    return url;
}

/**
 * Serializa el payload de navegacion para incluirlo en el HTML hidratado.
 * Formato: <script type="application/json" id="elur-nav-state">{...}</script>
 */
export function serializeNavPayload(payload: SSRNavPayload): string {
    const json = escapeJsonForScript(JSON.stringify(payload));
    return `<script type="application/json" id="elur-nav-state">${json}</script>`;
}

/**
 * Parsea el payload de navegacion desde el HTML hidratado (cliente).
 */
export function parseNavPayload(html: string): SSRNavPayload | null {
    const match = html.match(
        /<script type="application\/json" id="elur-nav-state">(.+?)<\/script>/,
    );
    if (!match) return null;
    try {
        const payload = JSON.parse(match[1]) as SSRNavPayload;
        // V10/ADR-0151 — contrato canónico versionado: un payload sin
        // `v` o fuera de la ventana [MIN, CURRENT] no es válido para
        // re-sembrar el stack.
        if (
            typeof payload.v !== "number" ||
            payload.v < NAV_STATE_MIN_VERSION ||
            payload.v > NAV_STATE_VERSION
        ) {
            return null;
        }
        return payload;
    } catch {
        return null;
    }
}
