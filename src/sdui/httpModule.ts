// src/sdui/httpModule.ts — módulo host "http": transporte mínimo del
// cliente SDUI en motores embebidos (ADR-0184 §consumidor): el runtime
// no tiene fetch (`backends/native` es DOM-free), la capacidad vive en
// el host y se invoca por el contrato de módulos (ADR-0076).
//
// CONTRATO del comando `request`:
//   input  { method, url, headers?, body? } — headers es un objeto
//          JSON plano {nombre: valor} (referencia opaca `HttpHeaders`);
//          body es texto ya serializado por el cliente.
//   output { status, body } — status HTTP real (0 si no hubo respuesta);
//          body crudo como texto. El status >= 400 NO es error del
//          comando: viaja en output y la política la decide el cliente.
//   error  code "network" — sin respuesta (DNS, TLS, timeout, cleartext
//          bloqueado por el SO). El módulo nunca lanza por 4xx/5xx.
//
// Límites del contrato (fail-closed): timeout 10 s conecta+lee; body de
// respuesta acotado a 4 MiB — más grande es "network"/"body_too_large",
// nunca un OOM silencioso en el hilo worker.
//
// La presencia la prueba el hello del host, nunca el def: sin binding el
// módulo negocia `unavailable` y `httpTransport` devuelve null — el
// cliente decide su política (fetch en web, error tipado en nativo).
//
// Bindings host: Android (`ElurHttpModule`, HttpURLConnection en la
// cola "worker" del registry). Linux declarado cuando exista el
// binding; web no lo lista — usa fetch.

import { declareModule, NATIVE_ABI_VERSION } from "../native/module";
import type { ModuleEntry, ModuleHandle, NativeModuleDef } from "../native/module";

export const HTTP_MODULE = "http";

/** Timeout de la petición completa (conexión + lectura) — ms. */
export const HTTP_TIMEOUT_MS = 10_000;
/** Techo del body de respuesta — 4 MiB de texto UTF-8. */
export const HTTP_MAX_BODY = 4 * 1024 * 1024;

export const httpModuleDef: NativeModuleDef = {
    name: HTTP_MODULE,
    abiVersion: NATIVE_ABI_VERSION,
    version: "1.0.0",
    capabilities: ["http-client"],
    platforms: ["android"],
    commands: {
        request: {
            input: {
                method: "string",
                url: "string",
                headers: "HttpHeaders|null",
                body: "string|null",
            },
            output: { status: "number", body: "string" },
        },
    },
};

export type HttpRequest = {
    method: string;
    url: string;
    headers?: Record<string, string>;
    body?: string;
};

export type HttpResponse = { status: number; body: string };

function isHandle(m: ModuleEntry | ModuleHandle): m is ModuleHandle {
    return typeof (m as ModuleHandle).invoke === "function";
}

/** Fábrica de transporte SDUI sobre el módulo host. `entry` es la
 *  entrada negociada (`resolveModule(HTTP_MODULE)`); sentinel
 *  `unavailable`/no-handle → null — el cliente compone su fallback
 *  (fetch en web) en vez de llamar a un módulo mudo.
 *
 *  ADR-0185 §egreso: `opts.allowHosts` cierra el transporte a una
 *  lista de `host[:port]` (sin esquema, match exacto case-insensitive)
 *  — una petición fuera de la lista rechaza antes de tocar el módulo,
 *  con `sdui.http.url` (URL sin autoridad parseable) o
 *  `sdui.http.host` (host no listado) como prefijo del mensaje.
 *  Sin `allowHosts` no hay filtro (la autoridad es del composition
 *  root, nunca del documento — el envelope no puede ampliarla). */
export function httpTransport(
    entry: ModuleEntry | ModuleHandle | null | undefined,
    opts?: { allowHosts?: string[] },
): ((req: HttpRequest) => Promise<HttpResponse>) | null {
    if (!entry || !isHandle(entry)) return null;
    const allowed = opts?.allowHosts?.map((h) => h.toLowerCase());
    return async (req: HttpRequest): Promise<HttpResponse> => {
        if (allowed) {
            // Sin `URL` en motores embebidos — la autoridad se extrae
            // por esquema+//; credenciales `u@h` quedan dentro del
            // grupo y rechazan por no-match (no se normalizan).
            const m = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/([^/?#]+)/
                .exec(req.url);
            if (!m) {
                throw new Error(
                    `[elur/sdui] sdui.http.url: URL sin autoridad ` +
                    `parseable: ${req.url}`);
            }
            if (!allowed.includes(m[1].toLowerCase())) {
                throw new Error(
                    `[elur/sdui] sdui.http.host: host fuera de la ` +
                    `allowlist de egreso: ${m[1]}`);
            }
        }
        const r = (await entry.invoke("request", {
            method: req.method,
            url: req.url,
            headers: req.headers ?? null,
            body: req.body ?? null,
        })) as { status?: unknown; body?: unknown } | null;
        if (!r || typeof r.status !== "number" || typeof r.body !== "string") {
            throw new Error(
                "[elur/sdui] http.request: respuesta malformada del host");
        }
        return { status: r.status, body: r.body };
    };
}

// ADR-0100 — el import ES la declaración: el cliente SDUI negocia
// `http` como optional en el mount; sin binding el hello no lo lista y
// la entrada negocia `unavailable` (httpTransport → null).
declareModule(httpModuleDef);
