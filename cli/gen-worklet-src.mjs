// cli/gen-worklet-src.mjs — extracción estática del src de worklets (ADR-0088).
//
// fn.toString() no existe bajo Hermes (toString → "[bytecode]"): el
// spec del worklet deja de ser serializable y el canal UI no puede
// evaluarlo. El toolchain extrae el literal de `fn` del propio bundle
// emitido (slice por offsets del AST — el texto fuente real) y lo
// inyecta como `__src` en opts: `worklet(fn, {…, __src: "…"})`.
// `worklet()` prefiere `__src` cuando existe.
//
// También valida las capturas declaradas en build: reutiliza
// validateWorkletSrc del framework (Bun importa el .ts directo — el
// mismo scanner que corre en runtime, sin duplicar reglas).
//
// ADR-0025 §capturas — linter estático formal (Capa 7): con el AST
// completo se hace análisis de scope real, no solo el scan de X.value
// del runtime DOM-free. Un identificador usado dentro de `fn` que no
// está ligado en el propio cuerpo (param/var/function/catch) NI
// declarado en `signals:{}`/`cesm:{}` NI es un global seguro del
// contexto UI es una captura implícita: en el contexto remoto sería
// undefined. Es ERROR de build salvo que el call-site lo marque con
// `__mainCaptures: [...]` — escape explícito para worklets que viven
// solo en el hilo principal (p.ej. un pump métrico sin binds
// compositor nunca viaja al contexto UI, ADR-0087 §elegibilidad).
//
// Alcance: solo call-sites `worklet(<fn literal> [, <objeto>])` en el
// bundle emitido. Un alias (`import {worklet as wk}`) o un primer
// argumento no-literal (variable, call) no se extrae — cae a
// fn.toString() en runtime y se emite diagnóstico.

import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { validateWorkletSrc } from "../src/animations/captureCheck";
import { importToolchainModule } from "./lib-platforms.mjs";

const babel = await importToolchainModule(
    "@babel/core",
    process.cwd(),
    resolve(dirname(fileURLToPath(import.meta.url)), ".."),
);

const isFnLit = (n) =>
    n && (n.type === "FunctionExpression" || n.type === "ArrowFunctionExpression");

const keyName = (p) =>
    p.type === "ObjectProperty" || p.type === "ObjectMethod"
        ? (p.key.name ?? p.key.value)
        : undefined;

/** Globales que existen en el contexto UI remoto (intrínsecos de
 *  QuickJS): un identificador libre que resuelve aquí no es captura.
 *  `console` no está — el contexto remoto no lo define. */
const SAFE_GLOBALS = new Set([
    "Math", "JSON", "Object", "Array", "Number", "String", "Boolean",
    "Symbol", "Date", "RegExp", "Error", "TypeError", "RangeError",
    "SyntaxError", "ReferenceError", "EvalError", "URIError",
    "Map", "Set", "WeakMap", "WeakSet", "Promise", "Proxy", "Reflect",
    "parseInt", "parseFloat", "isNaN", "isFinite", "NaN", "Infinity",
    "undefined", "globalThis", "arguments",
    "ArrayBuffer", "DataView",
    "Int8Array", "Uint8Array", "Uint8ClampedArray", "Int16Array",
    "Uint16Array", "Int32Array", "Uint32Array", "Float32Array",
    "Float64Array",
    "decodeURIComponent", "encodeURIComponent", "decodeURI", "encodeURI",
]);

const isInside = (p, root) =>
    p === root || !!p.findParent((q) => q === root);

/**
 * Identificadores libres del cuerpo del worklet que son capturas
 * ilegales: el binding resuelve FUERA de `fnPath` (o no existe →
 * global desconocido) y el nombre no está declarado en signals:{}
 * ni permitido por __mainCaptures ni es un global seguro del contexto
 * remoto. `this`/`arguments` solo son legales cuando los posee una
 * function anidada — en un arrow toman el del wrapper/módulo, que el
 * contexto remoto no reproduce.
 * @returns {Set<string>}
 */
function collectIllegalCaptures(fnPath, declared, allowMain) {
    const out = new Set();
    const legal = (name) =>
        declared.has(name) || allowMain.has(name) ||
        SAFE_GLOBALS.has(name) || name.startsWith("__uiwk");
    // `this`/`arguments` los liga la primera función NO-arrow hacia
    // arriba: un arrow anidado dentro del worklet no los frena — sin el
    // salto, `arguments`/`this` dentro de un arrow escaparían al módulo
    // y el check los daría por locales.
    const lexicalOwner = (p) => {
        let o = p.getFunctionParent();
        while (o && o.isArrowFunctionExpression()) o = o.getFunctionParent();
        return o;
    };
    fnPath.traverse({
        Identifier(p) {
            if (!p.isReferencedIdentifier()) return;
            const name = p.node.name;
            if (name === "arguments") {
                const o = lexicalOwner(p);
                if (!o || !isInside(o, fnPath)) out.add(name);
                return;
            }
            const b = p.scope.getBinding(name);
            if (b && isInside(b.path, fnPath)) return;
            if (!legal(name)) out.add(name);
        },
        ThisExpression(p) {
            const o = lexicalOwner(p);
            if (!o || o === fnPath || !isInside(o, fnPath)) {
                out.add("this");
            }
        },
    });
    return out;
}

/**
 * Extrae `__src` en cada `worklet(fnLit, optsLit)` del código emitido y
 * corre el linter de capturas (ADR-0025 §Capa 7) sobre cada call-site.
 * @param {string} code  bundle JS emitido por bun build
 * @param {string} fileLabel  nombre para diagnósticos
 * @returns {{ code: string, extracted: number, skipped: number,
 *             violations: string[] }}
 */
export function injectWorkletSrc(code, fileLabel = "bundle") {
    if (!code.includes("worklet(")) {
        return { code, extracted: 0, skipped: 0, violations: [] };
    }
    let extracted = 0, skipped = 0;
    const violations = [];
    const plugin = () => ({
        visitor: {
            CallExpression(path) {
                const callee = path.node.callee;
                if (callee.type !== "Identifier" || callee.name !== "worklet") return;
                const fnNode = path.node.arguments[0];
                if (!isFnLit(fnNode)) {
                    skipped++;
                    console.warn(
                        `[elur] ${fileLabel}: worklet() con fn no literal — ` +
                        `no se puede extraer src en build (cae a fn.toString())`);
                    return;
                }
                const src = code.slice(fnNode.start, fnNode.end);
                let opts = path.node.arguments[1];
                if (opts && opts.type !== "ObjectExpression") {
                    skipped++;
                    console.warn(
                        `[elur] ${fileLabel}: worklet() con opts no literal — ` +
                        `no se puede inyectar __src`);
                    return;
                }
                // Linter de capturas (ADR-0025 §Capa 7): scope real del
                // AST — todo identificador libre no declarado en
                // signals:{}, no listado en __mainCaptures:[] y no global
                // seguro es una captura que en el contexto remoto sería
                // undefined. `__mainCaptures` es el escape explícito para
                // worklets main-thread-only (p.ej. un pump métrico que
                // nunca es elegible al runner UI — ADR-0087 §elegibilidad).
                const sigProp = (opts?.properties ?? []).find(
                    (p) => keyName(p) === "signals");
                const declared = new Set(
                    sigProp?.value?.type === "ObjectExpression"
                        ? sigProp.value.properties.map(keyName).filter(Boolean)
                        : []);
                const allowProp = (opts?.properties ?? []).find(
                    (p) => keyName(p) === "__mainCaptures");
                const allowMain = new Set(
                    allowProp?.value?.type === "ArrayExpression"
                        ? allowProp.value.elements
                            .filter((e) => e?.type === "StringLiteral")
                            .map((e) => e.value)
                        : []);
                const illegal = collectIllegalCaptures(
                    path.get("arguments.0"), declared, allowMain);
                if (illegal.size) {
                    const names = [...illegal].join(", ");
                    const line = fnNode.loc?.start?.line;
                    violations.push(`${fileLabel}${line ? `:${line}` : ""}: ` +
                        `worklet captura no declarada: ${names}`);
                    console.error(
                        `[elur-lint] ${fileLabel}${line ? `:${line}` : ""}: ` +
                        `worklet captura ${names} fuera de signals:{} — ` +
                        `decláralas o márcalo main-only con __mainCaptures:[]`);
                }
                if (!opts) {
                    opts = { type: "ObjectExpression", properties: [] };
                    path.node.arguments.push(opts);
                }
                if ((opts.properties ?? []).some((p) => keyName(p) === "__src")) return;
                opts.properties.push({
                    type: "ObjectProperty",
                    key: { type: "Identifier", name: "__src" },
                    value: { type: "StringLiteral", value: src },
                    computed: false, shorthand: false,
                });
                extracted++;
            },
        },
    });
    const out = babel.transformSync(code, {
        filename: fileLabel,
        babelrc: false, configFile: false,
        plugins: [plugin],
        // Solo re-emisión del AST — sin transforms de sintaxis.
        generatorOpts: { comments: true, compact: false },
    });
    return { code: out.code ?? code, extracted, skipped, violations };
}
