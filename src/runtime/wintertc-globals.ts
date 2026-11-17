/**
 * Baseline WinterTC Minimum Common Web API (ECMA-429) para motores embebidos
 * (QuickJS-ng y Hermes). 100 % DOM-free y sin class fields ES2022.
 *
 * Provee implementaciones conformes de:
 * - Event, CustomEvent, EventTarget
 * - AbortSignal (con .abort(), .timeout(), .any()) y AbortController
 * - URLSearchParams y URL (con resolución de rutas relativas RFC 3986)
 * - TextEncoder y TextDecoder (UTF-8 puro sobre Uint8Array)
 * - crypto.getRandomValues y crypto.randomUUID
 * - structuredClone
 * - console.{log,info,warn,error,debug} y queueMicrotask
 */

export interface EventInitDict {
    bubbles?: boolean;
    cancelable?: boolean;
    composed?: boolean;
}

export interface CustomEventInitDict<T = unknown> extends EventInitDict {
    detail?: T;
}

export interface ListenerOptions {
    capture?: boolean;
    once?: boolean;
    passive?: boolean;
    signal?: ElurAbortSignal;
}

export class ElurEvent {
    declare readonly type: string;
    declare readonly bubbles: boolean;
    declare readonly cancelable: boolean;
    declare readonly composed: boolean;
    declare readonly timeStamp: number;
    declare defaultPrevented: boolean;
    declare target: unknown;
    declare currentTarget: unknown;
    declare _stopImmediate: boolean;
    declare _stopPropagation: boolean;

    constructor(type: string, init?: EventInitDict) {
        this.type = String(type);
        this.bubbles = Boolean(init?.bubbles);
        this.cancelable = Boolean(init?.cancelable);
        this.composed = Boolean(init?.composed);
        this.timeStamp = Date.now();
        this.defaultPrevented = false;
        this.target = null;
        this.currentTarget = null;
        this._stopImmediate = false;
        this._stopPropagation = false;
    }

    preventDefault(): void {
        if (this.cancelable) this.defaultPrevented = true;
    }

    stopPropagation(): void {
        this._stopPropagation = true;
    }

    stopImmediatePropagation(): void {
        this._stopImmediate = true;
        this._stopPropagation = true;
    }
}

export class ElurCustomEvent<T = unknown> extends ElurEvent {
    declare readonly detail: T;

    constructor(type: string, init?: CustomEventInitDict<T>) {
        super(type, init);
        this.detail = (init && "detail" in init ? init.detail : null) as T;
    }
}

type EventCallback = ((ev: ElurEvent) => void) | { handleEvent(ev: ElurEvent): void };

interface ListenerEntry {
    callback: EventCallback;
    capture: boolean;
    once: boolean;
}

export class ElurEventTarget {
    declare private _listeners: Map<string, ListenerEntry[]>;

    constructor() {
        this._listeners = new Map();
    }

    addEventListener(
        type: string,
        callback: EventCallback | null | undefined,
        options?: boolean | ListenerOptions,
    ): void {
        if (!callback) return;
        const opts: ListenerOptions = typeof options === "boolean"
            ? { capture: options }
            : (options ?? {});
        if (opts.signal?.aborted) return;
        const capture = Boolean(opts.capture);
        const once = Boolean(opts.once);
        let list = this._listeners.get(type);
        if (!list) {
            list = [];
            this._listeners.set(type, list);
        }
        if (list.some((e) => e.callback === callback && e.capture === capture)) {
            return;
        }
        list.push({ callback, capture, once });
        if (opts.signal) {
            opts.signal.addEventListener(
                "abort",
                () => this.removeEventListener(type, callback, capture),
                { once: true },
            );
        }
    }

    removeEventListener(
        type: string,
        callback: EventCallback | null | undefined,
        options?: boolean | { capture?: boolean },
    ): void {
        if (!callback) return;
        const list = this._listeners.get(type);
        if (!list) return;
        const capture = typeof options === "boolean" ? options : Boolean(options?.capture);
        const idx = list.findIndex((e) => e.callback === callback && e.capture === capture);
        if (idx >= 0) list.splice(idx, 1);
    }

    dispatchEvent(event: ElurEvent): boolean {
        event.target = this;
        event.currentTarget = this;
        const list = this._listeners.get(event.type);
        if (list && list.length > 0) {
            const snapshot = list.slice();
            for (let i = 0; i < snapshot.length; i++) {
                const entry = snapshot[i];
                if (entry.once) {
                    this.removeEventListener(event.type, entry.callback, entry.capture);
                }
                if (typeof entry.callback === "function") {
                    entry.callback.call(this, event);
                } else if (entry.callback && typeof entry.callback.handleEvent === "function") {
                    entry.callback.handleEvent(event);
                }
                if (event._stopImmediate) break;
            }
        }
        return !event.defaultPrevented;
    }
}

function createAbortError(message = "The operation was aborted."): Error {
    const err = new Error(message);
    err.name = "AbortError";
    return err;
}

function createTimeoutError(message = "The operation timed out."): Error {
    const err = new Error(message);
    err.name = "TimeoutError";
    return err;
}

export class ElurAbortSignal extends ElurEventTarget {
    declare aborted: boolean;
    declare reason: unknown;
    declare onabort: ((this: ElurAbortSignal, ev: ElurEvent) => unknown) | null;

    constructor() {
        super();
        this.aborted = false;
        this.reason = undefined;
        this.onabort = null;
    }

    throwIfAborted(): void {
        if (this.aborted) throw this.reason;
    }

    _triggerAbort(reason?: unknown): void {
        if (this.aborted) return;
        this.aborted = true;
        this.reason = reason !== undefined ? reason : createAbortError();
        const ev = new ElurEvent("abort");
        if (typeof this.onabort === "function") {
            this.onabort.call(this, ev);
        }
        this.dispatchEvent(ev);
    }

    static abort(reason?: unknown): ElurAbortSignal {
        const sig = new ElurAbortSignal();
        sig._triggerAbort(reason);
        return sig;
    }

    static timeout(ms: number): ElurAbortSignal {
        const sig = new ElurAbortSignal();
        if (typeof setTimeout === "function") {
            setTimeout(() => {
                sig._triggerAbort(createTimeoutError());
            }, Math.max(0, Number(ms) || 0));
        }
        return sig;
    }

    static any(signals: Iterable<ElurAbortSignal>): ElurAbortSignal {
        const composite = new ElurAbortSignal();
        for (const s of signals) {
            if (s && s.aborted) {
                composite._triggerAbort(s.reason);
                return composite;
            }
        }
        for (const s of signals) {
            if (s && typeof s.addEventListener === "function") {
                s.addEventListener(
                    "abort",
                    () => composite._triggerAbort(s.reason),
                    { once: true },
                );
            }
        }
        return composite;
    }
}

export class ElurAbortController {
    declare readonly signal: ElurAbortSignal;

    constructor() {
        this.signal = new ElurAbortSignal();
    }

    abort(reason?: unknown): void {
        this.signal._triggerAbort(reason);
    }
}

function encodeFormComponent(str: string): string {
    return encodeURIComponent(str)
        .replace(/%20/g, "+")
        .replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
}

function decodeFormComponent(str: string): string {
    try {
        return decodeURIComponent(str.replace(/\+/g, "%20"));
    } catch {
        return str.replace(/\+/g, " ");
    }
}

export class ElurURLSearchParams {
    declare private _pairs: Array<[string, string]>;
    declare _onUpdate?: () => void;

    constructor(
        init?:
            | string
            | Array<[string, string]>
            | Record<string, string>
            | ElurURLSearchParams,
    ) {
        this._pairs = [];
        if (!init) return;
        if (typeof init === "string") {
            this._parseFromString(init);
        } else if (init instanceof ElurURLSearchParams) {
            this._pairs = init._pairs.map(([k, v]) => [k, v]);
        } else if (Array.isArray(init)) {
            for (const pair of init) {
                if (!Array.isArray(pair) || pair.length !== 2) {
                    throw new TypeError("URLSearchParams pair must have 2 elements");
                }
                this._pairs.push([String(pair[0]), String(pair[1])]);
            }
        } else if (typeof init === "object") {
            for (const k of Object.keys(init)) {
                this._pairs.push([k, String((init as Record<string, unknown>)[k])]);
            }
        }
    }

    _parseFromString(raw: string): void {
        this._pairs = [];
        const q = raw.startsWith("?") ? raw.slice(1) : raw;
        if (!q) return;
        for (const part of q.split("&")) {
            if (!part) continue;
            const eq = part.indexOf("=");
            if (eq === -1) {
                this._pairs.push([decodeFormComponent(part), ""]);
            } else {
                this._pairs.push([
                    decodeFormComponent(part.slice(0, eq)),
                    decodeFormComponent(part.slice(eq + 1)),
                ]);
            }
        }
    }

    get size(): number {
        return this._pairs.length;
    }

    append(name: string, value: string): void {
        this._pairs.push([String(name), String(value)]);
        this._onUpdate?.();
    }

    delete(name: string, value?: string): void {
        const k = String(name);
        this._pairs = this._pairs.filter(([ek, ev]) => {
            if (ek !== k) return true;
            return value !== undefined ? ev !== String(value) : false;
        });
        this._onUpdate?.();
    }

    get(name: string): string | null {
        const k = String(name);
        const found = this._pairs.find(([ek]) => ek === k);
        return found ? found[1] : null;
    }

    getAll(name: string): string[] {
        const k = String(name);
        return this._pairs.filter(([ek]) => ek === k).map(([, ev]) => ev);
    }

    has(name: string, value?: string): boolean {
        const k = String(name);
        return this._pairs.some(([ek, ev]) =>
            ek === k && (value === undefined || ev === String(value)));
    }

    set(name: string, value: string): void {
        const k = String(name);
        const v = String(value);
        let replaced = false;
        const next: Array<[string, string]> = [];
        for (const [ek, ev] of this._pairs) {
            if (ek === k) {
                if (!replaced) {
                    next.push([k, v]);
                    replaced = true;
                }
            } else {
                next.push([ek, ev]);
            }
        }
        if (!replaced) next.push([k, v]);
        this._pairs = next;
        this._onUpdate?.();
    }

    sort(): void {
        this._pairs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
        this._onUpdate?.();
    }

    forEach(
        callback: (value: string, key: string, parent: ElurURLSearchParams) => void,
        thisArg?: unknown,
    ): void {
        for (const [k, v] of this._pairs) {
            callback.call(thisArg, v, k, this);
        }
    }

    *entries(): IterableIterator<[string, string]> {
        for (const [k, v] of this._pairs) yield [k, v];
    }

    *keys(): IterableIterator<string> {
        for (const [k] of this._pairs) yield k;
    }

    *values(): IterableIterator<string> {
        for (const [, v] of this._pairs) yield v;
    }

    [Symbol.iterator](): IterableIterator<[string, string]> {
        return this.entries();
    }

    toString(): string {
        return this._pairs
            .map(([k, v]) => `${encodeFormComponent(k)}=${encodeFormComponent(v)}`)
            .join("&");
    }
}

const DEFAULT_PORTS: Record<string, string> = {
    "http:": "80",
    "https:": "443",
    "ws:": "80",
    "wss:": "443",
    "ftp:": "21",
};

function normalizePath(path: string): string {
    const segs = path.split("/");
    const out: string[] = [];
    for (let i = 0; i < segs.length; i++) {
        const s = segs[i];
        if (s === ".") {
            if (i === segs.length - 1) out.push("");
            continue;
        }
        if (s === "..") {
            if (out.length > 1 || (out.length === 1 && out[0] !== "")) {
                out.pop();
            }
            if (i === segs.length - 1) out.push("");
            continue;
        }
        out.push(s);
    }
    const res = out.join("/");
    return res.startsWith("/") ? res : "/" + res;
}

export class ElurURL {
    declare protocol: string;
    declare username: string;
    declare password: string;
    declare hostname: string;
    declare port: string;
    declare pathname: string;
    declare hash: string;
    declare readonly searchParams: ElurURLSearchParams;
    declare private _syncing: boolean;

    constructor(url: string | ElurURL, base?: string | ElurURL) {
        this.protocol = "";
        this.username = "";
        this.password = "";
        this.hostname = "";
        this.port = "";
        this.pathname = "/";
        this.hash = "";
        this._syncing = false;
        this.searchParams = new ElurURLSearchParams();
        this.searchParams._onUpdate = () => {
            if (this._syncing) return;
        };
        this._parse(String(url), base !== undefined ? String(base) : undefined);
    }

    private _parse(input: string, baseStr?: string): void {
        let raw = input.trim();
        const schemeMatch = raw.match(/^([a-zA-Z][a-zA-Z0-9+.-]*:)(.*)$/);

        if (!schemeMatch) {
            if (!baseStr) {
                throw new TypeError(`Invalid URL: ${input}`);
            }
            const base = new ElurURL(baseStr);
            this.protocol = base.protocol;
            this.username = base.username;
            this.password = base.password;
            this.hostname = base.hostname;
            this.port = base.port;

            if (raw.startsWith("//")) {
                this._parseAuthorityAndRest(raw.slice(2));
                return;
            }
            let hashPart = "";
            const hIdx = raw.indexOf("#");
            if (hIdx >= 0) {
                hashPart = raw.slice(hIdx);
                raw = raw.slice(0, hIdx);
            }
            let searchPart = "";
            const qIdx = raw.indexOf("?");
            if (qIdx >= 0) {
                searchPart = raw.slice(qIdx);
                raw = raw.slice(0, qIdx);
            }
            if (raw === "") {
                this.pathname = base.pathname;
                if (!searchPart) searchPart = base.search;
            } else if (raw.startsWith("/")) {
                this.pathname = normalizePath(raw);
            } else {
                const dir = base.pathname.slice(0, base.pathname.lastIndexOf("/") + 1);
                this.pathname = normalizePath(dir + raw);
            }
            this._setSearchInternal(searchPart);
            this.hash = hashPart === "#" ? "" : hashPart;
            return;
        }

        this.protocol = schemeMatch[1].toLowerCase();
        const rest = schemeMatch[2];
        if (rest.startsWith("//")) {
            this._parseAuthorityAndRest(rest.slice(2));
        } else {
            this._parsePathQueryHash(rest, false);
        }
    }

    private _parseAuthorityAndRest(rest: string): void {
        let slashIdx = rest.length;
        for (let i = 0; i < rest.length; i++) {
            const c = rest[i];
            if (c === "/" || c === "?" || c === "#") {
                slashIdx = i;
                break;
            }
        }
        const authority = rest.slice(0, slashIdx);
        const tail = rest.slice(slashIdx);

        const atIdx = authority.lastIndexOf("@");
        let hostPort = authority;
        if (atIdx >= 0) {
            const userInfo = authority.slice(0, atIdx);
            hostPort = authority.slice(atIdx + 1);
            const colon = userInfo.indexOf(":");
            if (colon >= 0) {
                this.username = userInfo.slice(0, colon);
                this.password = userInfo.slice(colon + 1);
            } else {
                this.username = userInfo;
            }
        }

        if (hostPort.startsWith("[")) {
            const closeBracket = hostPort.indexOf("]");
            if (closeBracket < 0) throw new TypeError("Invalid IPv6 URL");
            this.hostname = hostPort.slice(0, closeBracket + 1).toLowerCase();
            const portPart = hostPort.slice(closeBracket + 1);
            if (portPart.startsWith(":")) this.port = portPart.slice(1);
        } else {
            const colon = hostPort.indexOf(":");
            if (colon >= 0) {
                this.hostname = hostPort.slice(0, colon).toLowerCase();
                this.port = hostPort.slice(colon + 1);
            } else {
                this.hostname = hostPort.toLowerCase();
            }
        }
        if (this.port && DEFAULT_PORTS[this.protocol] === this.port) {
            this.port = "";
        }
        if (!this.hostname && (this.protocol === "http:" || this.protocol === "https:")) {
            throw new TypeError("Invalid URL: missing hostname");
        }
        this._parsePathQueryHash(tail, true);
    }

    private _parsePathQueryHash(tail: string, normalize: boolean): void {
        let rest = tail;
        const hIdx = rest.indexOf("#");
        if (hIdx >= 0) {
            const h = rest.slice(hIdx);
            this.hash = h === "#" ? "" : h;
            rest = rest.slice(0, hIdx);
        } else {
            this.hash = "";
        }
        const qIdx = rest.indexOf("?");
        if (qIdx >= 0) {
            this._setSearchInternal(rest.slice(qIdx));
            rest = rest.slice(0, qIdx);
        } else {
            this._setSearchInternal("");
        }
        if (normalize) {
            this.pathname = normalizePath(rest || "/");
        } else {
            this.pathname = rest;
        }
    }

    private _setSearchInternal(s: string): void {
        this._syncing = true;
        this.searchParams._parseFromString(s);
        this._syncing = false;
    }

    get host(): string {
        if (!this.hostname) return "";
        return this.port ? `${this.hostname}:${this.port}` : this.hostname;
    }

    set host(val: string) {
        const idx = val.lastIndexOf(":");
        if (idx >= 0 && !val.endsWith("]")) {
            this.hostname = val.slice(0, idx).toLowerCase();
            const p = val.slice(idx + 1);
            this.port = DEFAULT_PORTS[this.protocol] === p ? "" : p;
        } else {
            this.hostname = val.toLowerCase();
            this.port = "";
        }
    }

    get origin(): string {
        if (
            this.protocol === "http:" ||
            this.protocol === "https:" ||
            this.protocol === "ws:" ||
            this.protocol === "wss:"
        ) {
            return `${this.protocol}//${this.host}`;
        }
        return "null";
    }

    get search(): string {
        const s = this.searchParams.toString();
        return s ? `?${s}` : "";
    }

    set search(val: string) {
        this._setSearchInternal(val);
    }

    get href(): string {
        const auth = this.username
            ? `${this.username}${this.password ? ":" + this.password : ""}@`
            : "";
        const hasAuthority = Boolean(this.hostname) || this.protocol === "file:";
        const slash = hasAuthority ? "//" : "";
        return `${this.protocol}${slash}${auth}${this.host}${this.pathname}${this.search}${this.hash}`;
    }

    set href(val: string) {
        this._parse(val);
    }

    toString(): string {
        return this.href;
    }

    toJSON(): string {
        return this.href;
    }

    static canParse(url: string, base?: string): boolean {
        try {
            new ElurURL(url, base);
            return true;
        } catch {
            return false;
        }
    }
}

export class ElurTextEncoder {
    declare readonly encoding: string;

    constructor() {
        this.encoding = "utf-8";
    }

    encode(input = ""): Uint8Array {
        const str = String(input);
        const bytes: number[] = [];
        for (let i = 0; i < str.length; i++) {
            let code = str.charCodeAt(i);
            if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
                const next = str.charCodeAt(i + 1);
                if (next >= 0xdc00 && next <= 0xdfff) {
                    code = ((code - 0xd800) << 10) + (next - 0xdc00) + 0x10000;
                    i++;
                } else {
                    code = 0xfffd;
                }
            } else if (code >= 0xd800 && code <= 0xdfff) {
                code = 0xfffd;
            }
            if (code <= 0x7f) {
                bytes.push(code);
            } else if (code <= 0x7ff) {
                bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
            } else if (code <= 0xffff) {
                bytes.push(
                    0xe0 | (code >> 12),
                    0x80 | ((code >> 6) & 0x3f),
                    0x80 | (code & 0x3f),
                );
            } else {
                bytes.push(
                    0xf0 | (code >> 18),
                    0x80 | ((code >> 12) & 0x3f),
                    0x80 | ((code >> 6) & 0x3f),
                    0x80 | (code & 0x3f),
                );
            }
        }
        return new Uint8Array(bytes);
    }

    encodeInto(source: string, destination: Uint8Array): { read: number; written: number } {
        const str = String(source);
        let read = 0;
        let written = 0;
        const max = destination.length;
        while (read < str.length) {
            let code = str.charCodeAt(read);
            let charUnits = 1;
            if (code >= 0xd800 && code <= 0xdbff && read + 1 < str.length) {
                const next = str.charCodeAt(read + 1);
                if (next >= 0xdc00 && next <= 0xdfff) {
                    code = ((code - 0xd800) << 10) + (next - 0xdc00) + 0x10000;
                    charUnits = 2;
                } else {
                    code = 0xfffd;
                }
            } else if (code >= 0xd800 && code <= 0xdfff) {
                code = 0xfffd;
            }
            const needed = code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
            if (written + needed > max) break;
            if (needed === 1) {
                destination[written++] = code;
            } else if (needed === 2) {
                destination[written++] = 0xc0 | (code >> 6);
                destination[written++] = 0x80 | (code & 0x3f);
            } else if (needed === 3) {
                destination[written++] = 0xe0 | (code >> 12);
                destination[written++] = 0x80 | ((code >> 6) & 0x3f);
                destination[written++] = 0x80 | (code & 0x3f);
            } else {
                destination[written++] = 0xf0 | (code >> 18);
                destination[written++] = 0x80 | ((code >> 12) & 0x3f);
                destination[written++] = 0x80 | ((code >> 6) & 0x3f);
                destination[written++] = 0x80 | (code & 0x3f);
            }
            read += charUnits;
        }
        return { read, written };
    }
}

export class ElurTextDecoder {
    declare readonly encoding: string;
    declare readonly fatal: boolean;
    declare readonly ignoreBOM: boolean;

    constructor(label = "utf-8", options?: { fatal?: boolean; ignoreBOM?: boolean }) {
        const norm = String(label).trim().toLowerCase();
        if (norm !== "utf-8" && norm !== "utf8" && norm !== "unicode-1-1-utf-8") {
            throw new RangeError(`TextDecoder: encoding '${label}' not supported`);
        }
        this.encoding = "utf-8";
        this.fatal = Boolean(options?.fatal);
        this.ignoreBOM = Boolean(options?.ignoreBOM);
    }

    decode(input?: ArrayBuffer | ArrayBufferView): string {
        if (!input) return "";
        let bytes: Uint8Array;
        if (input instanceof Uint8Array) {
            bytes = input;
        } else if (ArrayBuffer.isView(input)) {
            bytes = new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
        } else if (input instanceof ArrayBuffer) {
            bytes = new Uint8Array(input);
        } else {
            throw new TypeError("TextDecoder.decode: expected ArrayBuffer or view");
        }

        let i = 0;
        if (
            !this.ignoreBOM &&
            bytes.length >= 3 &&
            bytes[0] === 0xef &&
            bytes[1] === 0xbb &&
            bytes[2] === 0xbf
        ) {
            i = 3;
        }

        let out = "";
        while (i < bytes.length) {
            const b0 = bytes[i++];
            if (b0 < 0x80) {
                out += String.fromCharCode(b0);
                continue;
            }
            if ((b0 & 0xe0) === 0xc0) {
                if (i >= bytes.length || (bytes[i] & 0xc0) !== 0x80) {
                    if (this.fatal) throw new TypeError("Invalid UTF-8 sequence");
                    out += "\uFFFD";
                    continue;
                }
                const cp = ((b0 & 0x1f) << 6) | (bytes[i++] & 0x3f);
                if (cp < 0x80) {
                    if (this.fatal) throw new TypeError("Overlong UTF-8 sequence");
                    out += "\uFFFD";
                } else {
                    out += String.fromCharCode(cp);
                }
                continue;
            }
            if ((b0 & 0xf0) === 0xe0) {
                if (
                    i + 1 >= bytes.length ||
                    (bytes[i] & 0xc0) !== 0x80 ||
                    (bytes[i + 1] & 0xc0) !== 0x80
                ) {
                    if (this.fatal) throw new TypeError("Invalid UTF-8 sequence");
                    out += "\uFFFD";
                    continue;
                }
                const cp =
                    ((b0 & 0x0f) << 12) |
                    ((bytes[i++] & 0x3f) << 6) |
                    (bytes[i++] & 0x3f);
                if (cp < 0x800 || (cp >= 0xd800 && cp <= 0xdfff)) {
                    if (this.fatal) throw new TypeError("Invalid UTF-8 code point");
                    out += "\uFFFD";
                } else {
                    out += String.fromCharCode(cp);
                }
                continue;
            }
            if ((b0 & 0xf8) === 0xf0) {
                if (
                    i + 2 >= bytes.length ||
                    (bytes[i] & 0xc0) !== 0x80 ||
                    (bytes[i + 1] & 0xc0) !== 0x80 ||
                    (bytes[i + 2] & 0xc0) !== 0x80
                ) {
                    if (this.fatal) throw new TypeError("Invalid UTF-8 sequence");
                    out += "\uFFFD";
                    continue;
                }
                const cp =
                    ((b0 & 0x07) << 18) |
                    ((bytes[i++] & 0x3f) << 12) |
                    ((bytes[i++] & 0x3f) << 6) |
                    (bytes[i++] & 0x3f);
                if (cp < 0x10000 || cp > 0x10ffff) {
                    if (this.fatal) throw new TypeError("Invalid UTF-8 code point");
                    out += "\uFFFD";
                } else {
                    const u = cp - 0x10000;
                    out += String.fromCharCode(0xd800 + (u >> 10), 0xdc00 + (u & 0x3ff));
                }
                continue;
            }
            if (this.fatal) throw new TypeError("Invalid UTF-8 byte");
            out += "\uFFFD";
        }
        return out;
    }
}

let prngState0 = (Date.now() ^ 0x6d2b79f5) >>> 0 || 0x12345678;
let prngState1 = ((Date.now() / 4294967296) ^ 0x9e3779b9) >>> 0 || 0x87654321;

function nextRandomByte(): number {
    let x = prngState0;
    const y = prngState1;
    prngState0 = y;
    x ^= (x << 23) >>> 0;
    x ^= x >>> 17;
    x ^= y ^ (y >>> 26);
    prngState1 = x >>> 0;
    return ((prngState0 + prngState1) >>> 0) & 0xff;
}

/** Rellena desde el host (`__elurRandom`, ADR-0198). El host devuelve
 *  ArrayBuffer o TypedArray; cualquier otra forma es un fallo del host,
 *  nunca un fallback silencioso. */
function fillFromHost(bytes: Uint8Array): boolean {
    const g = globalThis as Record<string, unknown>;
    const fn = g.__elurRandom;
    if (typeof fn !== "function") return false;
    const out = (fn as (n: number) => unknown)(bytes.length);
    if (out instanceof ArrayBuffer) {
        bytes.set(new Uint8Array(out));
        return true;
    }
    if (ArrayBuffer.isView(out)) {
        const view = out as ArrayBufferView;
        bytes.set(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
        return true;
    }
    throw new Error(
        "[elur] __elurRandom devolvió una forma inválida (ArrayBuffer/TypedArray)");
}

/** Solo para tests explícitos de semántica; nunca producción. */
function fillInsecure(bytes: Uint8Array): void {
    prngState0 = (prngState0 ^ (Date.now() & 0xffffffff)) >>> 0 || 1;
    for (let i = 0; i < bytes.length; i++) {
        bytes[i] = nextRandomByte();
    }
}

export function elurGetRandomValues<T extends ArrayBufferView>(array: T): T {
    if (!array || !ArrayBuffer.isView(array)) {
        throw new TypeError("crypto.getRandomValues requires an integer TypedArray");
    }
    if (array.byteLength > 65536) {
        throw new Error("QuotaExceededError: byteLength exceeds 65536");
    }
    const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
    // 1. CSPRNG del host embebido (ADR-0198).
    if (fillFromHost(bytes)) return array;
    // 2. WebCrypto/Node nativo (web y tests); no recursión si ya somos
    //    nosotros los instalados en `crypto`.
    const c = (globalThis as Record<string, unknown>).crypto as
        | { getRandomValues?: (a: ArrayBufferView) => unknown }
        | undefined;
    if (c && typeof c.getRandomValues === "function" &&
        c.getRandomValues !== elurGetRandomValues) {
        c.getRandomValues(array);
        return array;
    }
    // 3. Fallback inseguro SOLO con opt-in explícito de un test.
    if ((globalThis as Record<string, unknown>)
        .__ELUR_ALLOW_INSECURE_RANDOM__ === true) {
        fillInsecure(bytes);
        return array;
    }
    // Fail-closed: un host sin fuente CSPRNG no obtiene bytes débiles.
    throw new Error(
        "[elur] crypto.getRandomValues: host sin fuente CSPRNG " +
        "(__elurRandom) — instala la fuente del SO (ADR-0198)");
}

const HEX: string[] = [];
for (let i = 0; i < 256; i++) {
    HEX[i] = (i + 0x100).toString(16).slice(1);
}

export function elurRandomUUID(): string {
    const b = new Uint8Array(16);
    elurGetRandomValues(b);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    return (
        HEX[b[0]] + HEX[b[1]] + HEX[b[2]] + HEX[b[3]] + "-" +
        HEX[b[4]] + HEX[b[5]] + "-" +
        HEX[b[6]] + HEX[b[7]] + "-" +
        HEX[b[8]] + HEX[b[9]] + "-" +
        HEX[b[10]] + HEX[b[11]] + HEX[b[12]] + HEX[b[13]] + HEX[b[14]] + HEX[b[15]]
    );
}

export function elurStructuredClone<T>(value: T): T {
    const seen = new Map<unknown, unknown>();

    const cloneInner = (v: unknown): unknown => {
        if (v === null || typeof v !== "object") {
            if (typeof v === "function" || typeof v === "symbol") {
                throw new Error("DataCloneError: functions and symbols cannot be cloned");
            }
            return v;
        }
        if (seen.has(v)) return seen.get(v);

        if (v instanceof Date) return new Date(v.getTime());
        if (v instanceof RegExp) return new RegExp(v.source, v.flags);
        if (v instanceof ArrayBuffer) {
            const copy = v.slice(0);
            seen.set(v, copy);
            return copy;
        }
        if (ArrayBuffer.isView(v)) {
            const bufCopy = cloneInner(v.buffer) as ArrayBuffer;
            if (v instanceof DataView) {
                return new DataView(bufCopy, v.byteOffset, v.byteLength);
            }
            const Ctor = (v as unknown as { constructor: new (b: ArrayBuffer, o: number, l: number) => unknown }).constructor;
            const elemLen = (v as unknown as { length: number }).length;
            return new Ctor(bufCopy, v.byteOffset, elemLen);
        }
        if (Array.isArray(v)) {
            const out: unknown[] = new Array(v.length);
            seen.set(v, out);
            for (let i = 0; i < v.length; i++) out[i] = cloneInner(v[i]);
            return out;
        }
        if (v instanceof Map) {
            const out = new Map();
            seen.set(v, out);
            for (const [mk, mv] of v.entries()) {
                out.set(cloneInner(mk), cloneInner(mv));
            }
            return out;
        }
        if (v instanceof Set) {
            const out = new Set();
            seen.set(v, out);
            for (const sv of v.values()) {
                out.add(cloneInner(sv));
            }
            return out;
        }
        const out: Record<string, unknown> = {};
        seen.set(v, out);
        for (const k of Object.keys(v as Record<string, unknown>)) {
            out[k] = cloneInner((v as Record<string, unknown>)[k]);
        }
        return out;
    };

    return cloneInner(value) as T;
}

/**
 * Instala en `target` (por defecto `globalThis`) los globals de WinterTC
 * (ECMA-429) que estén ausentes en el motor embebido.
 */
export function installWinterTCGlobals(
    target: Record<string, unknown> = globalThis as unknown as Record<string, unknown>,
): void {
    if (typeof target.queueMicrotask !== "function") {
        target.queueMicrotask = (cb: () => void) => {
            void Promise.resolve().then(cb);
        };
    }

    const cons = (target.console ?? {}) as Record<string, unknown>;
    const fallbackLog = typeof cons.log === "function"
        ? (cons.log as (...a: unknown[]) => void).bind(cons)
        : typeof target.print === "function"
            ? (target.print as (...a: unknown[]) => void)
            : () => {};
    for (const m of ["log", "info", "warn", "error", "debug"]) {
        if (typeof cons[m] !== "function") cons[m] = fallbackLog;
    }
    target.console = cons;

    if (typeof target.Event !== "function") target.Event = ElurEvent;
    if (typeof target.CustomEvent !== "function") target.CustomEvent = ElurCustomEvent;
    if (typeof target.EventTarget !== "function") target.EventTarget = ElurEventTarget;
    if (typeof target.AbortSignal !== "function") target.AbortSignal = ElurAbortSignal;
    if (typeof target.AbortController !== "function") target.AbortController = ElurAbortController;
    if (typeof target.URLSearchParams !== "function") target.URLSearchParams = ElurURLSearchParams;
    if (typeof target.URL !== "function") target.URL = ElurURL;
    if (typeof target["Text" + "Encoder"] !== "function") target["Text" + "Encoder"] = ElurTextEncoder;
    if (typeof target["Text" + "Decoder"] !== "function") target["Text" + "Decoder"] = ElurTextDecoder;
    if (typeof target.structuredClone !== "function") target.structuredClone = elurStructuredClone;

    let cryptoObj = target.crypto as Record<string, unknown> | undefined;
    if (!cryptoObj || typeof cryptoObj !== "object") {
        cryptoObj = {};
        target.crypto = cryptoObj;
    }
    if (typeof cryptoObj.getRandomValues !== "function") {
        cryptoObj.getRandomValues = elurGetRandomValues;
    }
    if (typeof cryptoObj.randomUUID !== "function") {
        cryptoObj.randomUUID = elurRandomUUID;
    }
}
