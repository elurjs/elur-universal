/**
 * Servicio HTTP y `fetch` universal del Core (`@elurjs/universal`).
 *
 * Unifica el módulo nativo `"http"` (`ElurHttpModule.kt` en Android,
 * `libsoup-3.0` en Linux) y el `fetch` estándar en una superficie
 * DOM-free compatible con QuickJS-ng, Hermes y Web:
 * - Clases `ElurHeaders`, `ElurRequest`, `ElurResponse`
 * - `universalFetch(input, init)` con resolución de rutas relativas
 *   contra `baseUrl` (`setHttpBaseUrl`) y cancelación por `AbortSignal`
 * - `httpModuleDef` y `httpTransport` (contrato ADR-0184 / ADR-0185 / ADR-0188)
 */

import { declareModule, NATIVE_ABI_VERSION, resolveModule } from "./module";
import type { ModuleEntry, ModuleHandle, NativeModuleDef } from "./module";
import {
    ElurAbortSignal,
    ElurTextDecoder,
    ElurTextEncoder,
    ElurURL,
} from "../runtime/wintertc-globals";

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
    platforms: ["android", "linux", "windows"],
    commands: {
        request: {
            input: {
                method: "string",
                url: "string",
                headers: "HttpHeaders|null",
                body: "string|null",
                allow: "string[]?",
                allowPrivate: "boolean|null",
            },
            output: { status: "number", body: "string", finalUrl: "string" },
        },
    },
};

export type HttpRequest = {
    method: string;
    url: string;
    headers?: Record<string, string>;
    body?: string;
};

export type HttpResponse = {
    status: number;
    body: string;
    finalUrl?: string;
    headers?: Record<string, string>;
};

function isHandle(m: ModuleEntry | ModuleHandle): m is ModuleHandle {
    return typeof (m as ModuleHandle).invoke === "function";
}

/**
 * Fábrica de transporte HTTP sobre el módulo host (`resolveModule(HTTP_MODULE)`).
 * ADR-0185 / ADR-0188: `opts.allowHosts` restringe el egreso a una lista
 * de `host[:port]` tanto en el cliente como en cada salto de redirect del host.
 */
export function httpTransport(
    entry: ModuleEntry | ModuleHandle | null | undefined,
    opts?: { allowHosts?: string[]; allowPrivate?: boolean },
): ((req: HttpRequest, signal?: ElurAbortSignal | AbortSignal | null) => Promise<HttpResponse>) | null {
    if (!entry || !isHandle(entry)) return null;
    const allowed = opts?.allowHosts?.map((h) => h.toLowerCase());
    return async (
        req: HttpRequest,
        signal?: ElurAbortSignal | AbortSignal | null,
    ): Promise<HttpResponse> => {
        if (allowed) {
            const m = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/([^/?#]+)/.exec(req.url);
            if (!m) {
                throw new Error(
                    `[elur/sdui] sdui.http.url: URL sin autoridad parseable: ${req.url}`,
                );
            }
            if (!allowed.includes(m[1].toLowerCase())) {
                throw new Error(
                    `[elur/sdui] sdui.http.host: host fuera de la allowlist de egreso: ${m[1]}`,
                );
            }
        }
        const inv = entry.invoke("request", {
            method: req.method,
            url: req.url,
            headers: req.headers ?? null,
            body: req.body ?? null,
            allow: opts?.allowHosts,
            allowPrivate: opts?.allowPrivate ?? null,
        });
        const onAbort = () => { inv.cancel(); };
        if (signal && typeof signal.addEventListener === "function") {
            if (signal.aborted) {
                inv.cancel();
            } else {
                signal.addEventListener("abort", onAbort, { once: true });
            }
        }
        let r: { status?: unknown; body?: unknown; finalUrl?: unknown } | null;
        try {
            r = (await inv) as { status?: unknown; body?: unknown; finalUrl?: unknown } | null;
        } finally {
            if (signal && typeof signal.removeEventListener === "function") {
                signal.removeEventListener("abort", onAbort);
            }
        }
        if (!r || typeof r.status !== "number" || typeof r.body !== "string") {
            throw new Error("[elur/sdui] http.request: respuesta malformada del host");
        }
        return {
            status: r.status,
            body: r.body,
            ...(typeof r.finalUrl === "string" ? { finalUrl: r.finalUrl } : {}),
        };
    };
}

/** Registra `httpModuleDef` para negociación automática (ADR-0100). */
export function declareHttpModule(): void {
    declareModule(httpModuleDef);
}

export type HeadersInitType =
    | ElurHeaders
    | Record<string, string>
    | Array<[string, string]>;

export class ElurHeaders {
    declare private _map: Map<string, string>;

    constructor(init?: HeadersInitType) {
        this._map = new Map();
        if (!init) return;
        if (init instanceof ElurHeaders) {
            for (const [k, v] of init._map.entries()) this._map.set(k, v);
        } else if (Array.isArray(init)) {
            for (const [k, v] of init) this.append(k, v);
        } else if (typeof init === "object") {
            for (const k of Object.keys(init)) {
                this.set(k, (init as Record<string, string>)[k]);
            }
        }
    }

    append(name: string, value: string): void {
        const k = String(name).trim().toLowerCase();
        const v = String(value).trim();
        const prev = this._map.get(k);
        this._map.set(k, prev !== undefined ? `${prev}, ${v}` : v);
    }

    delete(name: string): void {
        this._map.delete(String(name).trim().toLowerCase());
    }

    get(name: string): string | null {
        const v = this._map.get(String(name).trim().toLowerCase());
        return v !== undefined ? v : null;
    }

    has(name: string): boolean {
        return this._map.has(String(name).trim().toLowerCase());
    }

    set(name: string, value: string): void {
        this._map.set(String(name).trim().toLowerCase(), String(value).trim());
    }

    forEach(
        callback: (value: string, key: string, parent: ElurHeaders) => void,
        thisArg?: unknown,
    ): void {
        for (const [k, v] of this._map.entries()) {
            callback.call(thisArg, v, k, this);
        }
    }

    *entries(): IterableIterator<[string, string]> {
        for (const pair of this._map.entries()) yield pair;
    }

    *keys(): IterableIterator<string> {
        for (const k of this._map.keys()) yield k;
    }

    *values(): IterableIterator<string> {
        for (const v of this._map.values()) yield v;
    }

    [Symbol.iterator](): IterableIterator<[string, string]> {
        return this.entries();
    }

    toRecord(): Record<string, string> {
        const out: Record<string, string> = {};
        for (const [k, v] of this._map.entries()) out[k] = v;
        return out;
    }
}

export interface FetchRequestInit {
    method?: string;
    headers?: HeadersInitType;
    body?: string | Uint8Array | ArrayBuffer | null;
    signal?: ElurAbortSignal | AbortSignal | null;
}

function bodyToString(body: FetchRequestInit["body"]): string | undefined {
    if (body === undefined || body === null) return undefined;
    if (typeof body === "string") return body;
    const dec = new ElurTextDecoder();
    return dec.decode(body);
}

export class ElurRequest {
    declare readonly url: string;
    declare readonly method: string;
    declare readonly headers: ElurHeaders;
    declare readonly signal: ElurAbortSignal;
    declare private _bodyText: string | undefined;
    declare bodyUsed: boolean;

    constructor(input: string | ElurURL | ElurRequest, init?: FetchRequestInit) {
        if (input instanceof ElurRequest) {
            this.url = resolveHttpUrl(input.url);
            this.method = (init?.method ?? input.method).toUpperCase();
            this.headers = new ElurHeaders(init?.headers ?? input.headers);
            this._bodyText = init && "body" in init
                ? bodyToString(init.body)
                : input._bodyText;
            this.signal = (init?.signal as ElurAbortSignal | undefined) ?? input.signal;
        } else {
            this.url = resolveHttpUrl(String(input));
            this.method = (init?.method ?? "GET").toUpperCase();
            this.headers = new ElurHeaders(init?.headers);
            this._bodyText = bodyToString(init?.body);
            this.signal = (init?.signal as ElurAbortSignal | undefined) ?? new ElurAbortSignal();
        }
        this.bodyUsed = false;
    }

    _rawBody(): string | undefined {
        return this._bodyText;
    }

    async text(): Promise<string> {
        this.bodyUsed = true;
        return this._bodyText ?? "";
    }

    async json<T = unknown>(): Promise<T> {
        const t = await this.text();
        return JSON.parse(t) as T;
    }

    async arrayBuffer(): Promise<ArrayBuffer> {
        const t = await this.text();
        const bytes = new ElurTextEncoder().encode(t);
        return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    }

    clone(): ElurRequest {
        return new ElurRequest(this.url, {
            method: this.method,
            headers: new ElurHeaders(this.headers),
            body: this._bodyText,
            signal: this.signal,
        });
    }
}

const STATUS_TEXTS: Record<number, string> = {
    200: "OK",
    201: "Created",
    204: "No Content",
    301: "Moved Permanently",
    302: "Found",
    304: "Not Modified",
    400: "Bad Request",
    401: "Unauthorized",
    403: "Forbidden",
    404: "Not Found",
    409: "Conflict",
    422: "Unprocessable Entity",
    429: "Too Many Requests",
    500: "Internal Server Error",
    502: "Bad Gateway",
    503: "Service Unavailable",
};

export interface ResponseInitDict {
    status?: number;
    statusText?: string;
    headers?: HeadersInitType;
    url?: string;
    redirected?: boolean;
}

export class ElurResponse {
    declare readonly status: number;
    declare readonly statusText: string;
    declare readonly ok: boolean;
    declare readonly redirected: boolean;
    declare readonly url: string;
    declare readonly headers: ElurHeaders;
    declare private _bodyText: string;
    declare bodyUsed: boolean;

    constructor(body?: string | Uint8Array | ArrayBuffer | null, init?: ResponseInitDict) {
        const status = init?.status ?? 200;
        this.status = status;
        this.statusText = init?.statusText ?? STATUS_TEXTS[status] ?? "";
        this.ok = status >= 200 && status < 300;
        this.redirected = Boolean(init?.redirected);
        this.url = init?.url ?? "";
        this.headers = new ElurHeaders(init?.headers);
        this._bodyText = bodyToString(body) ?? "";
        this.bodyUsed = false;
    }

    async text(): Promise<string> {
        if (this.bodyUsed) {
            throw new TypeError("Body has already been consumed.");
        }
        this.bodyUsed = true;
        return this._bodyText;
    }

    async json<T = unknown>(): Promise<T> {
        const t = await this.text();
        return JSON.parse(t) as T;
    }

    async arrayBuffer(): Promise<ArrayBuffer> {
        const t = await this.text();
        const bytes = new ElurTextEncoder().encode(t);
        return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    }

    clone(): ElurResponse {
        if (this.bodyUsed) {
            throw new TypeError("Cannot clone a Response whose body is already used.");
        }
        return new ElurResponse(this._bodyText, {
            status: this.status,
            statusText: this.statusText,
            headers: new ElurHeaders(this.headers),
            url: this.url,
            redirected: this.redirected,
        });
    }

    static json(data: unknown, init?: ResponseInitDict): ElurResponse {
        const headers = new ElurHeaders(init?.headers);
        if (!headers.has("content-type")) {
            headers.set("content-type", "application/json; charset=utf-8");
        }
        return new ElurResponse(JSON.stringify(data), { ...init, headers });
    }

    static error(): ElurResponse {
        return new ElurResponse("", { status: 0, statusText: "" });
    }
}

let configuredBaseUrl: string | undefined;
let customHttpAdapter: ((req: HttpRequest) => Promise<HttpResponse>) | undefined;
let hostHttpEntry: ModuleEntry | ModuleHandle | null = null;

/** Registra el handle builtin del host embebido para `universalFetch` sin exigir negociación manual. */
export function setHostHttpEntry(entry: ModuleEntry | ModuleHandle | null): void {
    hostHttpEntry = entry;
}

export function clearHostHttpEntry(entry: ModuleEntry | ModuleHandle): void {
    if (hostHttpEntry === entry) hostHttpEntry = null;
}

/**
 * Configura la URL base (`baseUrl` de `elur.app.json`) para resolver
 * peticiones relativas (`fetch("/api/...")`) en motores embebidos.
 */
export function setHttpBaseUrl(baseUrl: string | undefined): void {
    configuredBaseUrl = baseUrl ? baseUrl.trim() : undefined;
}

export function getHttpBaseUrl(): string | undefined {
    if (configuredBaseUrl) return configuredBaseUrl;
    const g = globalThis as unknown as { location?: { origin?: string; href?: string } };
    if (g.location && typeof g.location.origin === "string" && g.location.origin !== "null") {
        return g.location.origin;
    }
    return undefined;
}

/**
 * Permite inyectar un adaptador HTTP personalizado (para tests en memoria
 * o interceptores corporativos).
 */
export function setHttpAdapter(
    adapter: ((req: HttpRequest) => Promise<HttpResponse>) | undefined,
): void {
    customHttpAdapter = adapter;
}

export function resolveHttpUrl(rawUrl: string): string {
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(rawUrl)) {
        return new ElurURL(rawUrl).href;
    }
    const base = getHttpBaseUrl();
    if (!base) {
        throw new TypeError(
            `[elur/http] URL relativa '${rawUrl}' requiere configurar baseUrl (setHttpBaseUrl o elur.app.json)`,
        );
    }
    return new ElurURL(rawUrl, base).href;
}

const nativeSystemFetch: typeof fetch | undefined =
    typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : undefined;

/**
 * `fetch` universal DOM-free:
 * 1. Si se inyectó `setHttpAdapter`, usa ese adaptador.
 * 2. Si el módulo nativo `"http"` está negociado en el host embebido,
 *    invoca `"http.request"` a través de `ModuleRuntime`.
 * 3. Si existe `fetch` nativo del entorno (Web/Bun/Node), delega en él.
 */
export async function universalFetch(
    input: string | ElurURL | ElurRequest,
    init?: FetchRequestInit,
): Promise<ElurResponse> {
    const req = input instanceof ElurRequest && !init
        ? input
        : new ElurRequest(input, init);
    const sig = req.signal;
    if (sig && sig.aborted) {
        throw sig.reason ?? new Error("The operation was aborted.");
    }

    const executeRequest = async (): Promise<HttpResponse> => {
        const httpReq: HttpRequest = {
            method: req.method,
            url: req.url,
            headers: req.headers.toRecord(),
            body: req._rawBody(),
        };
        if (customHttpAdapter) {
            return customHttpAdapter(httpReq);
        }
        const modEntry = resolveModule(HTTP_MODULE) ?? hostHttpEntry;
        let allowHosts: string[] | undefined;
        if (configuredBaseUrl) {
            try {
                const baseHost = new ElurURL(configuredBaseUrl).host.toLowerCase();
                const reqHost = new ElurURL(req.url).host.toLowerCase();
                if (baseHost && baseHost === reqHost) {
                    allowHosts = [baseHost];
                }
            } catch {
                // URL inválida: deja que el transporte aplique su validación normal.
            }
        }
        const transport = httpTransport(modEntry, allowHosts ? { allowHosts } : undefined);
        if (transport) {
            return transport(httpReq, sig);
        }
        if (nativeSystemFetch) {
            const r = await nativeSystemFetch(req.url, {
                method: req.method,
                headers: req.headers.toRecord(),
                body: req._rawBody(),
                signal: sig as unknown as AbortSignal,
            });
            const text = await r.text();
            const hdrs: Record<string, string> = {};
            r.headers.forEach((v, k) => { hdrs[k] = v; });
            return {
                status: r.status,
                body: text,
                finalUrl: r.url || req.url,
                headers: hdrs,
            };
        }
        throw new Error("[elur/http] módulo 'http' no disponible en el host");
    };

    if (!sig || typeof sig.addEventListener !== "function") {
        const res = await executeRequest();
        return new ElurResponse(res.body, {
            status: res.status,
            url: res.finalUrl ?? req.url,
            headers: res.headers,
            redirected: Boolean(res.finalUrl && res.finalUrl !== req.url),
        });
    }

    return new Promise<ElurResponse>((resolve, reject) => {
        let settled = false;
        const onAbort = () => {
            if (settled) return;
            settled = true;
            reject(sig.reason ?? new Error("The operation was aborted."));
        };
        if (sig.aborted) {
            onAbort();
            return;
        }
        sig.addEventListener("abort", onAbort, { once: true });
        executeRequest().then(
            (res) => {
                if (settled) return;
                settled = true;
                sig.removeEventListener("abort", onAbort);
                resolve(
                    new ElurResponse(res.body, {
                        status: res.status,
                        url: res.finalUrl ?? req.url,
                        headers: res.headers,
                        redirected: Boolean(res.finalUrl && res.finalUrl !== req.url),
                    }),
                );
            },
            (err) => {
                if (settled) return;
                settled = true;
                sig.removeEventListener("abort", onAbort);
                reject(err);
            },
        );
    });
}

/**
 * Instala `Headers`, `Request`, `Response` y `fetch` en `target`
 * cuando no están definidos en el motor embebido.
 */
export function installFetchGlobals(
    target: Record<string, unknown> = globalThis as unknown as Record<string, unknown>,
): void {
    if (typeof target.Headers !== "function") target.Headers = ElurHeaders;
    if (typeof target.Request !== "function") target.Request = ElurRequest;
    if (typeof target.Response !== "function") target.Response = ElurResponse;
    if (typeof target.fetch !== "function") target.fetch = universalFetch;
}
