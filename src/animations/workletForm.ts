// Capa 6 — forma literal del src de worklet (ADR-0185/0188). DOM-free.
// Es el contrato de frontera de CUALQUIER runner que re-evalúe `src`
// fuera del closure vivo (contexto UI nativo, Worker web): el texto
// solo admite una función literal — evaluar `return (src)` no corre
// nada, así el materializador nunca ejecuta código sin presupuesto.
// Vive en animations/ porque lo consume cualquier runner-boundary, no
// solo el validador SDUI; sdui/worklets.ts lo re-exporta por compat.

const PARAMS_RE = /^[^(){};=]*$/;
const IDCHAR = /^[$\w]$/;

const ARROW_IDENT_RE = /^[$A-Z_a-z][$\w]*/;
const RESERVED_WORDS = new Set([
    "arguments", "await", "break", "case", "catch", "class", "const",
    "continue", "debugger", "default", "delete", "do", "else", "enum",
    "eval", "export", "extends", "false", "finally", "for", "function",
    "if", "implements", "import", "in", "instanceof", "interface", "let",
    "new", "null", "package", "private", "protected", "public", "return",
    "static", "super", "switch", "this", "throw", "true", "try",
    "typeof", "var", "void", "while", "with", "yield",
]);

function skipWs(s: string, i: number): number {
    while (i < s.length && /\s/.test(s[i])) i++;
    return i;
}

function scanParams(s: string, i: number): number {
    if (s[i] !== "(") return -1;
    const close = s.indexOf(")", i + 1);
    if (close < 0 || !PARAMS_RE.test(s.slice(i + 1, close))) return -1;
    return close + 1;
}

function scanBlock(s: string, i: number): number {
    if (s[i] !== "{") return -1;
    let depth = 0;
    for (let j = i; j < s.length; j++) {
        if (s[j] === "{") depth++;
        else if (s[j] === "}") {
            depth--;
            if (depth === 0) return j + 1;
        }
    }
    return -1;
}

function skipString(s: string, i: number, q: string): number {
    for (let j = i + 1; j < s.length; j++) {
        if (s[j] === "\\") { j++; continue; }
        if (s[j] === q) return j;
        if (q !== "`" && (s[j] === "\n" || s[j] === "\r")) return -1;
    }
    return -1;
}

function scanArrowBody(s: string, i: number): boolean {
    let depth = 0;
    let saw = false;
    for (let j = i; j < s.length; j++) {
        const c = s[j];
        if (c === "/" && s[j + 1] === "/") {
            return false;
        }
        if (c === "/" && s[j + 1] === "*") {
            const e = s.indexOf("*/", j + 2);
            if (e < 0) return false;
            j = e + 1;
            continue;
        }
        if (c === "'" || c === '"' || c === "`") {
            j = skipString(s, j, c);
            if (j < 0) return false;
            saw = true;
            continue;
        }
        if (/\s/.test(c)) continue;
        saw = true;
        if (c === "(" || c === "[" || c === "{") depth++;
        else if (c === ")" || c === "]" || c === "}") {
            if (--depth < 0) return false;
        } else if ((c === "," || c === ";") && depth === 0) {
            return false;
        }
    }
    return depth === 0 && saw;
}

/** `src` evalúa a función sin ejecutar nada (ADR-0185/0188): solo la
 *  forma `function …(params){body}` (async opcional) o `params => body`
 *  — la evaluación `return (src)` de una expresión arbitraria
 *  ejecutaría IIFEs y el operador coma en el materializador, sin
 *  presupuesto. Tras el cuerpo `function` solo se admite whitespace;
 *  tras `=>` el cuerpo se escanea sin `,`/`;` top-level (cualquier
 *  cola fuera del literal es un efecto → rechazado). Los keywords
 *  `async`/`function` exigen frontera de identificador:
 *  `functionx(){}` es una llamada, no una función. */
export function isWorkletSrcLiteral(src: string): boolean {
    const s = src;
    let i = skipWs(s, 0);
    if (s.startsWith("async", i) && !IDCHAR.test(s[i + 5] ?? "")) {
        i = skipWs(s, i + 5);
    }
    if (s.startsWith("function", i) && !IDCHAR.test(s[i + 8] ?? "")) {
        i = skipWs(s, i + 8);
        const nm = /^[$\w]+/.exec(s.slice(i));
        if (nm) i = skipWs(s, i + nm[0].length);
        const pe = scanParams(s, i);
        if (pe < 0) return false;
        i = skipWs(s, pe);
        const be = scanBlock(s, i);
        return be >= 0 && skipWs(s, be) === s.length;
    }
    if (s[i] === "(") {
        const pe = scanParams(s, i);
        if (pe < 0) return false;
        i = skipWs(s, pe);
    } else {
        const nm = ARROW_IDENT_RE.exec(s.slice(i));
        if (!nm || RESERVED_WORDS.has(nm[0])) return false;
        i = skipWs(s, i + nm[0].length);
    }
    if (!s.startsWith("=>", i)) return false;
    i = skipWs(s, i + 2);
    if (s[i] === "{") {
        const be = scanBlock(s, i);
        return be >= 0 && skipWs(s, be) === s.length;
    }
    return scanArrowBody(s, i);
}

/** `import(` dinámico dentro del cuerpo — es sintaxis, no un nombre,
 *  así que el sombreado de parámetros no lo alcanza. `obj.import()` es
 *  legal y se excluye por el `.`; el `(` tras whitespace importa igual.
 *  Falso rechazo posible dentro de un string literal — fail-closed
 *  (ADR-0188: el escáner conservador miente siempre hacia rechazo). */
const DYNAMIC_IMPORT_RE = /(^|[^\w$.])import\s*\(/;

/** El cuerpo de un worklet puede computar pero no cargar más código:
 *  `import("url")` abre un canal de egreso que ni el sombreado de
 *  globals ni la cuota cubren (el módulo importado corre con los
 *  globals REALES del contexto, no los ensombrecidos). Rechazado en
 *  TODA frontera de compilación: realm principal (evalWorkletFn) y
 *  runners remotos (contexto UI, Worker web). */
export function hasDynamicImport(src: string): boolean {
    return DYNAMIC_IMPORT_RE.test(src);
}

/** Nombre de captura admisible — los locales van como parámetros del
 *  `new Function` que materializa el src en TODA frontera (realm
 *  principal, contexto UI, Worker web): un nombre que no sea
 *  identificador inyectaría sintaxis en la lista de parámetros
 *  (`{"a;alert(1)//": "sig"}`). Fail-closed igual que el form. */
export function isIdentName(s: string): boolean {
    return /^[$A-Z_a-z][$\w]*$/.test(s);
}

/** Globals con poder ambiente ensombrecidos a `undefined` dentro del
 *  worklet evaluado (ADR-0185/0188/0189): el worklet solo debe leer
 *  signals y escribir vía capturas — I/O, timers, módulos, eval
 *  anidado, el propio `globalThis` y las superficies del host embebido
 *  (`ElurBridge`, `ElurSharedMemory`, los entry points `__elur_*` y
 *  los controles de cuota del runner) no son alcanzables. En web el
 *  mismo array cubre los nombres del Worker (`importScripts`,
 *  `postMessage`, `close`, `self`, `Worker`), las superficies de
 *  egreso/comms alternativas de `fetch` (`navigator.sendBeacon`,
 *  `WebTransport`, `BroadcastChannel`/`MessageChannel`, `Image`,
 *  `Audio`, `open`), almacenamiento (`indexedDB`, `localStorage`,
 *  `sessionStorage`, `caches`), `WebAssembly` (construcción de código
 *  que no pasa por los ctores envenenados), y la superficie DOM del
 *  realm principal (`document`/`location`/`history`/`top`/`parent`/
 *  `opener`, observers, `addEventListener` — vigilancia ambiental,
 *  `requestAnimationFrame`/`requestIdleCallback` — scheduling fuera
 *  del driver). Colisión con un nombre de captura: la captura gana
 *  (los locals van tras las sombras en el param-list). No es sandbox
 *  real: la cadena de prototipos del motor sigue expuesta (límite
 *  declarado). */
export const SHADOWED_GLOBALS = [
    "globalThis", "self", "window", "global", "Function", "eval",
    "fetch", "XMLHttpRequest", "WebSocket", "EventSource", "Worker",
    "importScripts", "postMessage", "close", "setTimeout",
    "setInterval", "setImmediate", "queueMicrotask", "Promise",
    "require", "process", "module", "exports", "std", "os", "print",
    "console", "Proxy", "Reflect", "SharedArrayBuffer", "Atomics",
    "WebAssembly", "navigator", "WebTransport", "BroadcastChannel",
    "MessageChannel", "indexedDB", "localStorage", "sessionStorage",
    "caches", "FileSystemSyncAccessHandle", "createSyncAccessHandle",
    "document", "location", "history", "top", "parent", "frames",
    "opener", "open", "Image", "Audio", "Notification",
    "customElements", "addEventListener", "removeEventListener",
    "dispatchEvent", "requestAnimationFrame", "requestIdleCallback",
    "MutationObserver", "ResizeObserver", "IntersectionObserver",
    "PerformanceObserver",
    "ElurBridge", "ElurSharedMemory",
    "__elurCallHandler", "__elurCallHandlerWithString", "__elurFlush",
    "__elurWorkletArm", "__elurWorkletDisarm", "__elurInterruptRecovery",
];
