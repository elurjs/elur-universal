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
// Alcance: solo call-sites `worklet(<fn literal> [, <objeto>])` en el
// bundle emitido. Un alias (`import {worklet as wk}`) o un primer
// argumento no-literal (variable, call) no se extrae — cae a
// fn.toString() en runtime y se emite diagnóstico.

import * as babel from "@babel/core";
import { validateWorkletSrc } from "../src/animations/captureCheck";

const isFnLit = (n) =>
    n && (n.type === "FunctionExpression" || n.type === "ArrowFunctionExpression");

const keyName = (p) =>
    p.type === "ObjectProperty" || p.type === "ObjectMethod"
        ? (p.key.name ?? p.key.value)
        : undefined;

/**
 * Extrae `__src` en cada `worklet(fnLit, optsLit)` del código emitido.
 * @param {string} code  bundle JS emitido por bun build
 * @param {string} fileLabel  nombre para diagnósticos
 * @returns {{ code: string, extracted: number, skipped: number }}
 */
export function injectWorkletSrc(code, fileLabel = "bundle") {
    if (!code.includes("worklet(")) return { code, extracted: 0, skipped: 0 };
    let extracted = 0, skipped = 0;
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
                // Validación de capturas en build: mismas reglas que el
                // runtime — X.value en src debe estar en signals:{}.
                const sigProp = (opts?.properties ?? []).find(
                    (p) => keyName(p) === "signals");
                const declared = sigProp?.value?.type === "ObjectExpression"
                    ? sigProp.value.properties.map(keyName).filter(Boolean)
                    : [];
                const { missing } = validateWorkletSrc(src, declared);
                if (missing.length) {
                    console.warn(
                        `[elur] ${fileLabel}: worklet captura signals no ` +
                        `declaradas: ${missing.join(", ")} — decláralas en signals:{}`);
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
    return { code: out.code ?? code, extracted, skipped };
}
