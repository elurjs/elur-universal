// src/sdui/codegen.ts — puente bidireccional IA ↔ Código (ADR-0237 §A8):
// `ejectEnvelopeToTs` / `ejectA2uiToTs` (SDUI/A2UI → TypeScript idiomático
// `ui\`...\``) y `promoteUiSourceToEnvelope` (subconjunto declarativo de
// `ui\`...\`` → `SduiEnvelope` v2, fail-closed ante lógica imperativa).
// 100 % DOM-free.

import type { IRNodeType } from "../ir/schema";
import { createA2uiRenderer, type A2uiMessage } from "./a2ui";
import { diagnostic, type Diagnostic } from "./diagnostics";
import { mountEnvelope, SDUI_VERSION, type SduiEnvelope } from "./envelope";
import type { RichNode, RichValue } from "./lower";

export type EjectOpts = {
    componentName?: string;
    includeImports?: boolean;
};

function identSafe(raw: string): string {
    const clean = raw.replace(/[^A-Za-z0-9_$]/g, "_");
    return /^[0-9]/.test(clean) ? `_${clean}` : (clean || "screen");
}

function collectEmits(node: RichNode | undefined, out: Set<string>): void {
    if (!node || typeof node !== "object") return;
    if (node.on && typeof node.on === "object") {
        const vals = Object.values(node.on);
        for (let i = 0; i < vals.length; i++) {
            const ev = vals[i] as { intents?: Array<{ emit?: string }> };
            if (Array.isArray(ev?.intents)) {
                for (let j = 0; j < ev.intents.length; j++) {
                    if (typeof ev.intents[j]?.emit === "string") {
                        out.add(ev.intents[j].emit!);
                    }
                }
            }
        }
    }
    if (Array.isArray(node.children)) {
        for (let i = 0; i < node.children.length; i++) {
            collectEmits(node.children[i], out);
        }
    }
    if (node.else) collectEmits(node.else, out);
    if (node.cases) {
        const ks = Object.keys(node.cases);
        for (let i = 0; i < ks.length; i++) collectEmits(node.cases[ks[i]], out);
    }
    if (node.default) collectEmits(node.default, out);
    if (node.list?.renderItem && typeof node.list.renderItem === "object") {
        collectEmits(node.list.renderItem as RichNode, out);
    }
}

function formatRichValue(v: RichValue): string {
    if (typeof v === "string") return JSON.stringify(v);
    if (typeof v === "number" || typeof v === "boolean") return String(v);
    if (v && typeof v === "object" && "ref" in v && typeof (v as { ref: unknown }).ref === "string") {
        return `\${${identSafe((v as { ref: string }).ref)}}`;
    }
    return `\${${JSON.stringify(v)}}`;
}

function formatAttrValue(v: unknown): string {
    if (typeof v === "string") return JSON.stringify(v);
    return `\${${JSON.stringify(v)}}`;
}

function renderNodeToUi(node: RichNode, indent: string, signalNames: Set<string>): string {
    const tag = node.type || "view";
    const attrs: string[] = [];
    if (node.id) attrs.push(`id=${JSON.stringify(node.id)}`);
    if (node.style && Object.keys(node.style).length > 0) {
        attrs.push(`style=\${${JSON.stringify(node.style)}}`);
    }
    if (node.props) {
        const pks = Object.keys(node.props);
        for (let i = 0; i < pks.length; i++) {
            const k = pks[i];
            attrs.push(`${k}=${formatAttrValue(node.props[k])}`);
        }
    }
    if (node.on && typeof node.on === "object") {
        const onRec = node.on as Record<string, { intents?: unknown[] } | undefined>;
        const evs = Object.keys(onRec);
        for (let i = 0; i < evs.length; i++) {
            const evName = evs[i];
            const spec = onRec[evName];
            const intents = Array.isArray(spec?.intents) ? spec.intents : [];
            const stmts: string[] = [];
            for (let j = 0; j < intents.length; j++) {
                const it = intents[j] as Record<string, unknown>;
                if (typeof it.set === "string") {
                    const sigVar = identSafe(it.set);
                    if (signalNames.has(it.set)) {
                        stmts.push(`${sigVar}.value = ${JSON.stringify(it.value ?? null)}`);
                    }
                } else if (typeof it.emit === "string") {
                    stmts.push(`props.onEmit?.(${JSON.stringify(it.emit)}, ${JSON.stringify(it.args ?? {})})`);
                } else if (typeof it.nav === "string") {
                    stmts.push(`props.onNav?.(${JSON.stringify(it.nav)})`);
                }
            }
            const body = stmts.length > 0 ? stmts.join("; ") : "/* noop */";
            attrs.push(`on:${evName}=\${() => { ${body}; }}`);
        }
    }

    const openAttr = attrs.length > 0 ? " " + attrs.join(" ") : "";
    const hasChildren = Array.isArray(node.children) && node.children.length > 0;
    const hasText = node.text !== undefined;

    if (!hasChildren && !hasText) {
        return `${indent}<${tag}${openAttr} />`;
    }
    if (!hasChildren && hasText) {
        const txt = typeof node.text === "string"
            ? node.text
            : formatRichValue(node.text!);
        return `${indent}<${tag}${openAttr}>${txt}</${tag}>`;
    }
    const inner: string[] = [];
    if (hasText) {
        const txt = typeof node.text === "string" ? node.text : formatRichValue(node.text!);
        inner.push(`${indent}  ${txt}`);
    }
    for (let i = 0; i < (node.children?.length ?? 0); i++) {
        inner.push(renderNodeToUi(node.children![i], indent + "  ", signalNames));
    }
    return `${indent}<${tag}${openAttr}>\n${inner.join("\n")}\n${indent}</${tag}>`;
}

/** Convierte un `SduiEnvelope` a código TypeScript idiomático de Elur
 *  (`signal`, `ui\`...\``, interfaz de emits) listo para versionar en Git. */
export function ejectEnvelopeToTs(env: SduiEnvelope, opts?: EjectOpts): string {
    const name = identSafe(opts?.componentName ?? env.docId ?? "EjectedScreen");
    const includeImports = opts?.includeImports !== false;
    const emits = new Set<string>();
    collectEmits(env.doc.root, emits);

    const signalKeys = Object.keys(env.signals ?? {});
    const machineKeys = Object.keys(env.doc.machines ?? {});
    const allSigNames = new Set<string>([...signalKeys, ...machineKeys]);

    const lines: string[] = [];
    lines.push(`// Generado por \`elur sdui eject\` (ADR-0237) — docId: ${env.docId ?? "screen"}`);
    if (includeImports) {
        lines.push(`import { signal, ui } from "@elurjs/universal";`);
        lines.push("");
    }
    if (emits.size > 0) {
        const union = [...emits].sort().map((e) => JSON.stringify(e)).join(" | ");
        lines.push(`export type ${name}Emit = ${union};`);
    }
    lines.push(`export interface ${name}Props {`);
    lines.push(`    onEmit?: (name: ${emits.size > 0 ? `${name}Emit` : "string"}, args: Record<string, unknown>) => void;`);
    lines.push(`    onNav?: (path: string) => void;`);
    lines.push(`}`);
    lines.push("");
    lines.push(`export function ${name}(props: ${name}Props = {}) {`);
    for (let i = 0; i < signalKeys.length; i++) {
        const k = signalKeys[i];
        lines.push(`    const ${identSafe(k)} = signal(${JSON.stringify(env.signals![k])});`);
    }
    for (let i = 0; i < machineKeys.length; i++) {
        const k = machineKeys[i];
        lines.push(`    const ${identSafe(k)} = signal(${JSON.stringify(env.doc.machines![k].initial)});`);
    }
    if (signalKeys.length > 0 || machineKeys.length > 0) lines.push("");
    lines.push("    const view = ui`");
    if (env.doc.root) {
        lines.push(renderNodeToUi(env.doc.root, "      ", allSigNames));
    }
    lines.push("    `;");
    lines.push("");
    const retKeys = [...signalKeys, ...machineKeys].map((k) => identSafe(k));
    lines.push(
        retKeys.length > 0
            ? `    return { view, signals: { ${retKeys.join(", ")} } };`
            : `    return { view };`,
    );
    lines.push("}");
    return lines.join("\n") + "\n";
}

/** Materializa mensajes A2UI y emite su código TypeScript equivalente. */
export function ejectA2uiToTs(
    messages: readonly A2uiMessage[],
    opts?: EjectOpts & { surfaceId?: string },
): { ok: boolean; code?: string; envelope?: SduiEnvelope; diagnostics: Diagnostic[] } {
    const r = createA2uiRenderer();
    const diags: Diagnostic[] = [];
    for (let i = 0; i < messages.length; i++) {
        const res = r.apply(messages[i]);
        for (let j = 0; j < res.length; j++) diags.push(res[j]);
    }
    const sid = opts?.surfaceId ?? r.surfaces()[0];
    if (!sid) {
        return {
            ok: false,
            diagnostics: [
                ...diags,
                diagnostic("sdui.eject.no_surface", "schema", "error",
                    "no se encontró ninguna superficie A2UI materializable"),
            ],
        };
    }
    const env = r.envelope(sid);
    const transDiags = r.envelopeDiagnostics(sid);
    if (!env) {
        return { ok: false, diagnostics: [...diags, ...transDiags] };
    }
    return {
        ok: true,
        envelope: env,
        code: ejectEnvelopeToTs(env, {
            componentName: opts?.componentName ?? sid,
            includeImports: opts?.includeImports,
        }),
        diagnostics: [...diags, ...transDiags],
    };
}

// ---------------------------------------------------------------------------
// Promote: subconjunto declarativo de `ui\`...\`` → SduiEnvelope v2
// ---------------------------------------------------------------------------

export type PromoteResult = {
    ok: boolean;
    envelope?: SduiEnvelope;
    diagnostics: Diagnostic[];
};

const IMPERATIVE_FORBIDDEN: Array<{ re: RegExp; hint: string }> = [
    { re: /\b(?:window|document|localStorage|fetch)\b/, hint: "reemplaza efectos imperativos de host por `emit` o módulos declarativos" },
    { re: /\b(?:while|for)\s*\(/, hint: "usa `<list>` declarativo en lugar de bucles imperativos" },
    { re: /\b(?:eval|new\s+Function)\b/, hint: "evaluación dinámica prohibida en SDUI" },
];

function extractMatchingBrace(src: string, openIdx: number): { content: string; end: number } | null {
    let depth = 0;
    let inStr: string | null = null;
    for (let i = openIdx; i < src.length; i++) {
        const ch = src[i];
        if (inStr) {
            if (ch === "\\" && i + 1 < src.length) {
                i++;
                continue;
            }
            if (ch === inStr) inStr = null;
            continue;
        }
        if (ch === "\"" || ch === "'" || ch === "`") {
            inStr = ch;
            continue;
        }
        if (ch === "{") depth++;
        else if (ch === "}") {
            depth--;
            if (depth === 0) return { content: src.slice(openIdx + 1, i), end: i };
        }
    }
    return null;
}

function parseJsonLiteral(raw: string): { ok: true; value: unknown } | { ok: false } {
    try {
        return { ok: true, value: JSON.parse(raw.trim()) };
    } catch {
        // Permite llaves JS simples sin comillas en objetos planos ({ padding: 16, gap: 8 })
        try {
            const normalized = raw.trim().replace(/([{,]\s*)([A-Za-z_$][A-Za-z0-9_$]*)\s*:/g, "$1\"$2\":")
                .replace(/'([^'\\]*)'/g, "\"$1\"");
            return { ok: true, value: JSON.parse(normalized) };
        } catch {
            return { ok: false };
        }
    }
}

function parseOnHandlerExpr(expr: string): { intents: Array<Record<string, unknown>> } | null {
    const intents: Array<Record<string, unknown>> = [];
    const emitRe = /onEmit\?\.\(\s*["']([^"']+)["']\s*(?:,\s*(\{[^}]*\}))?\s*\)/g;
    let m: RegExpExecArray | null;
    while ((m = emitRe.exec(expr)) !== null) {
        const args = m[2] ? parseJsonLiteral(m[2]) : { ok: true as const, value: {} };
        intents.push({
            emit: m[1],
            args: args.ok && typeof args.value === "object" && args.value !== null ? args.value : {},
        });
    }
    const navRe = /onNav\?\.\(\s*["']([^"']+)["']\s*\)/g;
    while ((m = navRe.exec(expr)) !== null) {
        intents.push({ nav: m[1] });
    }
    const setRe = /([A-Za-z_$][A-Za-z0-9_$]*)\.value\s*=\s*([^;}\n]+)/g;
    while ((m = setRe.exec(expr)) !== null) {
        const parsed = parseJsonLiteral(m[2]);
        if (parsed.ok) {
            intents.push({ set: m[1], value: parsed.value });
        }
    }
    return intents.length > 0 ? { intents } : null;
}

/** Analiza un archivo/fragmento TypeScript con `signal(...)` y `ui\`...\``
 *  y lo promueve a un `SduiEnvelope` v2 semilla. Fail-closed ante lógica
 *  imperativa no serializable. */
export function promoteUiSourceToEnvelope(
    source: string,
    opts?: { docId?: string; aud?: string; seq?: number },
): PromoteResult {
    const diags: Diagnostic[] = [];

    for (let i = 0; i < IMPERATIVE_FORBIDDEN.length; i++) {
        if (IMPERATIVE_FORBIDDEN[i].re.test(source)) {
            diags.push(diagnostic(
                "sdui.promote.unsupported_imperative",
                "schema",
                "error",
                `código imperativo no promovible a SDUI: ${IMPERATIVE_FORBIDDEN[i].re.source}`,
                { hint: IMPERATIVE_FORBIDDEN[i].hint },
            ));
        }
    }
    if (diags.length > 0) return { ok: false, diagnostics: diags };

    const signals: Record<string, unknown> = {};
    const sigRe = /\bconst\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*signal\(([^)]+)\)/g;
    let sm: RegExpExecArray | null;
    while ((sm = sigRe.exec(source)) !== null) {
        const parsed = parseJsonLiteral(sm[2]);
        if (!parsed.ok) {
            diags.push(diagnostic("sdui.promote.signal_init", "schema", "error",
                `valor inicial no literal en signal "${sm[1]}"`,
                { hint: "usa un literal JSON serializable en signal(...)" }));
        } else {
            signals[sm[1]] = parsed.value;
        }
    }

    const uiStart = source.indexOf("ui`");
    if (uiStart < 0) {
        diags.push(diagnostic("sdui.promote.no_ui_template", "schema", "error",
            "no se encontró ninguna plantilla ui`...` en el código fuente"));
        return { ok: false, diagnostics: diags };
    }
    const uiEnd = source.indexOf("`", uiStart + 3);
    if (uiEnd < 0) {
        diags.push(diagnostic("sdui.promote.unterminated_template", "schema", "error",
            "plantilla ui`...` sin cierre `"));
        return { ok: false, diagnostics: diags };
    }

    const tpl = source.slice(uiStart + 3, uiEnd);
    let pos = 0;
    const len = tpl.length;

    const skipWs = () => {
        while (pos < len && /\s/.test(tpl[pos])) pos++;
    };

    const parseNode = (): RichNode | null => {
        skipWs();
        if (pos >= len || tpl[pos] !== "<") return null;
        pos++; // '<'
        if (tpl[pos] === "/") return null;
        const tagStart = pos;
        while (pos < len && /[A-Za-z0-9_-]/.test(tpl[pos])) pos++;
        const type = tpl.slice(tagStart, pos);
        if (!type) return null;

        const node: RichNode = { type: type as IRNodeType };
        const props: Record<string, unknown> = {};
        const on: Record<string, { intents: Array<Record<string, unknown>> }> = {};

        while (pos < len) {
            skipWs();
            if (tpl[pos] === "/" && tpl[pos + 1] === ">") {
                pos += 2;
                if (Object.keys(props).length > 0) node.props = props;
                if (Object.keys(on).length > 0) node.on = on as RichNode["on"];
                return node;
            }
            if (tpl[pos] === ">") {
                pos++;
                break;
            }
            const attrStart = pos;
            while (pos < len && /[A-Za-z0-9_:-]/.test(tpl[pos])) pos++;
            const attrName = tpl.slice(attrStart, pos);
            if (!attrName) {
                pos++;
                continue;
            }
            skipWs();
            let rawVal: unknown = true;
            if (tpl[pos] === "=") {
                pos++;
                skipWs();
                if (tpl[pos] === "\"" || tpl[pos] === "'") {
                    const q = tpl[pos++];
                    const vs = pos;
                    while (pos < len && tpl[pos] !== q) {
                        if (tpl[pos] === "\\") pos++;
                        pos++;
                    }
                    rawVal = tpl.slice(vs, pos);
                    if (pos < len) pos++;
                } else if (tpl[pos] === "$" && tpl[pos + 1] === "{") {
                    const br = extractMatchingBrace(tpl, pos + 1);
                    if (!br) {
                        diags.push(diagnostic("sdui.promote.unclosed_expr", "schema", "error",
                            `expresión \${...} sin cierre en atributo "${attrName}"`));
                        return null;
                    }
                    pos = br.end + 1;
                    if (attrName.startsWith("on:")) {
                        const parsedOn = parseOnHandlerExpr(br.content);
                        if (parsedOn) {
                            on[attrName.slice(3)] = parsedOn;
                        } else if (!br.content.includes("/* noop */")) {
                            diags.push(diagnostic("sdui.promote.unsupported_handler", "schema", "error",
                                `handler imperativo en "${attrName}" no traducible a intents SDUI`,
                                { hint: "usa props.onEmit('nombre', {}), props.onNav('/ruta') o sig.value = literal" }));
                        }
                        continue;
                    }
                    const lit = parseJsonLiteral(br.content);
                    if (lit.ok) {
                        rawVal = lit.value;
                    } else if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(br.content.trim())) {
                        rawVal = { ref: br.content.trim() };
                    } else {
                        diags.push(diagnostic("sdui.promote.unsupported_expr", "schema", "error",
                            `expresión dinámica no serializable en "${attrName}"`));
                        continue;
                    }
                }
            }
            if (attrName === "id" && typeof rawVal === "string") {
                node.id = rawVal;
            } else if (attrName === "style" && rawVal && typeof rawVal === "object") {
                node.style = rawVal as Record<string, unknown>;
            } else {
                props[attrName] = rawVal;
            }
        }

        if (Object.keys(props).length > 0) node.props = props;
        if (Object.keys(on).length > 0) node.on = on as RichNode["on"];

        const children: RichNode[] = [];
        let textBuf = "";
        while (pos < len) {
            if (tpl[pos] === "<" && tpl[pos + 1] === "/") {
                pos += 2;
                const closeStart = pos;
                while (pos < len && tpl[pos] !== ">") pos++;
                const closeTag = tpl.slice(closeStart, pos).trim();
                if (pos < len) pos++;
                if (closeTag !== type) {
                    diags.push(diagnostic("sdui.promote.mismatched_tag", "schema", "error",
                        `cierre </${closeTag}> no coincide con <${type}>`));
                }
                break;
            }
            if (tpl[pos] === "<") {
                const child = parseNode();
                if (child) children.push(child);
                else break;
            } else if (tpl[pos] === "$" && tpl[pos + 1] === "{") {
                const br = extractMatchingBrace(tpl, pos + 1);
                if (!br) break;
                pos = br.end + 1;
                const inner = br.content.trim();
                if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(inner) && textBuf.trim() === "" && children.length === 0) {
                    node.text = { ref: inner };
                } else {
                    textBuf += inner;
                }
            } else {
                textBuf += tpl[pos++];
            }
        }

        const trimmed = textBuf.trim();
        if (trimmed && node.text === undefined) node.text = trimmed;
        if (children.length > 0) node.children = children;
        return node;
    };

    const root = parseNode();
    if (!root || diags.some((d) => d.severity === "error")) {
        if (!root && diags.length === 0) {
            diags.push(diagnostic("sdui.promote.empty_template", "schema", "error",
                "la plantilla ui`...` no contiene ningún nodo raíz"));
        }
        return { ok: false, diagnostics: diags };
    }

    const envelope: SduiEnvelope = {
        sdui: SDUI_VERSION,
        seq: opts?.seq ?? 1,
        ...(opts?.docId ? { docId: opts.docId } : {}),
        ...(opts?.aud ? { aud: opts.aud } : {}),
        ...(Object.keys(signals).length > 0 ? { signals } : {}),
        doc: { root },
    };
    return { ok: true, envelope, diagnostics: diags };
}

function summarizeIrTree(node: unknown): unknown {
    if (!node || typeof node !== "object") return null;
    const n = node as {
        id?: string;
        type?: string;
        text?: unknown;
        children?: unknown[];
    };
    return {
        type: n.type,
        id: n.id,
        text: n.text,
        children: Array.isArray(n.children) ? n.children.map(summarizeIrTree) : [],
    };
}

/** Verifica equivalencia estructural del round-trip `envelope → eject → promote → IR`
 *  (ADR-0237 §A8). */
export function checkEjectPromoteEquivalence(
    env: SduiEnvelope,
): { equivalent: boolean; code: string; diagnostics: Diagnostic[] } {
    const code = ejectEnvelopeToTs(env);
    const promoted = promoteUiSourceToEnvelope(code, {
        docId: env.docId,
        aud: env.aud,
        seq: env.seq,
    });
    if (!promoted.ok || !promoted.envelope) {
        return { equivalent: false, code, diagnostics: promoted.diagnostics };
    }
    const origIr = mountEnvelope(env, {});
    const promIr = mountEnvelope(promoted.envelope, {});
    const eq = JSON.stringify(summarizeIrTree(origIr.document.root)) ===
        JSON.stringify(summarizeIrTree(promIr.document.root));
    return {
        equivalent: eq,
        code,
        diagnostics: promoted.diagnostics,
    };
}
