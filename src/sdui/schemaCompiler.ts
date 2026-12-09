// src/sdui/schemaCompiler.ts — compilador de gramáticas y Structured Outputs
// desde el catálogo Elur SDUI/A2UI (ADR-0233 §A1). DOM-free.
// Genera esquemas estrictos para JSON Schema 2020-12, OpenAI Structured Outputs,
// Anthropic Tool Input Schema, Gemini Response Schema y GBNF (llama.cpp).

import { STRICT_FLEXBOX_KEYS } from "../ir/schema";
import { A2UI_BASIC_CATALOG_V1, A2UI_COMPONENTS } from "./a2ui";
import { STANDARD_PERMISSIONS } from "./permissions";
import type { SignedCatalogManifest } from "./customCatalog";

export type SchemaFormat =
    | "json-schema"
    | "openai"
    | "anthropic"
    | "gemini"
    | "gbnf";

export type SchemaCompileOpts = {
    format: SchemaFormat;
    profile?: "compact" | "full";
    version?: "0.9" | "1.0";
    /** Subconjunto acotado de componentes A2UI para reducir tokens de prompt. */
    components?: string[];
    /** Catálogos custom firmados del proyecto a incluir en el esquema. */
    customCatalogs?: SignedCatalogManifest[];
};

const COMPACT_STYLE_KEYS = [
    "display", "flex", "flexDirection", "gap", "padding", "paddingHorizontal",
    "paddingVertical", "alignItems", "justifyContent", "backgroundColor",
    "borderRadius", "borderWidth", "borderColor", "width", "height",
    "minHeight", "color", "fontSize", "fontWeight", "lineHeight",
    "gridTemplateColumns", "gridTemplateRows", "gridAutoRows", "gridColumn", "gridRow",
];

function collectComponents(opts: SchemaCompileOpts): string[] {
    const base = opts.components && opts.components.length > 0
        ? opts.components.slice()
        : [...A2UI_COMPONENTS];
    const extra: string[] = [];
    if (opts.customCatalogs) {
        for (let i = 0; i < opts.customCatalogs.length; i++) {
            const ks = Object.keys(opts.customCatalogs[i].components);
            for (let j = 0; j < ks.length; j++) {
                if (base.indexOf(ks[j]) === -1 && extra.indexOf(ks[j]) === -1) {
                    extra.push(ks[j]);
                }
            }
        }
    }
    return [...base, ...extra];
}

function buildStyleSchema(profile: "compact" | "full"): Record<string, unknown> {
    const keys = profile === "compact"
        ? COMPACT_STYLE_KEYS
        : Array.from(STRICT_FLEXBOX_KEYS).sort();
    const properties: Record<string, unknown> = {};
    for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        const isColor = k.toLowerCase().includes("color");
        properties[k] = isColor
            ? { type: "string" }
            : { type: ["number", "string"] };
    }
    return {
        type: "object",
        additionalProperties: false,
        properties,
    };
}

function collectCustomPropSchemas(
    opts: SchemaCompileOpts,
    existingKeys: Set<string>,
    dynamicString: Record<string, unknown>,
): Record<string, Record<string, unknown>> {
    const out: Record<string, Record<string, unknown>> = {};
    if (!opts.customCatalogs || opts.customCatalogs.length === 0) return out;
    const enumsByProp = new Map<string, Set<string>>();
    const typeByProp = new Map<string, Set<string>>();
    const descByProp = new Map<string, string>();

    for (let i = 0; i < opts.customCatalogs.length; i++) {
        const comps = opts.customCatalogs[i].components;
        const compEntries = Object.entries(comps);
        for (let j = 0; j < compEntries.length; j++) {
            const schema = compEntries[j][1];
            const propEntries = Object.entries(schema.props ?? {});
            for (let k = 0; k < propEntries.length; k++) {
                const [propName, spec] = propEntries[k];
                if (existingKeys.has(propName)) continue;
                let tSet = typeByProp.get(propName);
                if (!tSet) {
                    tSet = new Set();
                    typeByProp.set(propName, tSet);
                }
                tSet.add(spec.type);
                if (spec.description && !descByProp.has(propName)) {
                    descByProp.set(propName, spec.description);
                }
                if (Array.isArray(spec.enum) && spec.enum.length > 0 && spec.type === "string") {
                    let eSet = enumsByProp.get(propName);
                    if (!eSet) {
                        eSet = new Set();
                        enumsByProp.set(propName, eSet);
                    }
                    for (let m = 0; m < spec.enum.length; m++) {
                        eSet.add(String(spec.enum[m]));
                    }
                }
            }
        }
    }

    typeByProp.forEach((types, propName) => {
        const desc = descByProp.get(propName);
        if (types.size === 1) {
            const only = Array.from(types)[0];
            if (only === "string") {
                const eSet = enumsByProp.get(propName);
                if (eSet && eSet.size > 0) {
                    out[propName] = {
                        type: "string",
                        enum: Array.from(eSet),
                        ...(desc ? { description: desc } : {}),
                    };
                } else {
                    out[propName] = desc
                        ? { ...dynamicString, description: desc }
                        : dynamicString;
                }
                return;
            }
            if (only === "number") {
                out[propName] = { type: "number", ...(desc ? { description: desc } : {}) };
                return;
            }
            if (only === "boolean") {
                out[propName] = { type: "boolean", ...(desc ? { description: desc } : {}) };
                return;
            }
            if (only === "array") {
                out[propName] = {
                    type: "array",
                    items: {},
                    ...(desc ? { description: desc } : {}),
                };
                return;
            }
            if (only === "object") {
                out[propName] = { type: "object", ...(desc ? { description: desc } : {}) };
                return;
            }
        }
        out[propName] = desc ? { description: desc } : {};
    });
    return out;
}

function buildA2uiFlatJsonSchema(opts: SchemaCompileOpts): Record<string, unknown> {
    const profile = opts.profile ?? "compact";
    const version = opts.version ?? "1.0";
    const components = collectComponents(opts);
    const pathProp = version === "1.0" ? "@path" : "path";

    const dynamicString = {
        oneOf: [
            { type: "string" },
            {
                type: "object",
                required: [pathProp],
                additionalProperties: false,
                properties: { [pathProp]: { type: "string" } },
            },
        ],
    };

    const baseComponentProps: Record<string, Record<string, unknown>> = {
        id: { type: "string", minLength: 1 },
        component: { type: "string", enum: components },
        text: dynamicString,
        label: dynamicString,
        variant: { type: "string" },
        children: { type: "array", items: { type: "string" } },
        child: { type: "string" },
        value: {
            oneOf: [
                { type: "string" },
                { type: "number" },
                { type: "boolean" },
                {
                    type: "object",
                    required: [pathProp],
                    additionalProperties: false,
                    properties: { [pathProp]: { type: "string" } },
                },
            ],
        },
        minValue: { type: "number" },
        maxValue: { type: "number" },
        steps: { type: "number" },
        pending: { type: "boolean" },
        style: buildStyleSchema(profile),
        action: {
            type: "object",
            additionalProperties: false,
            properties: {
                event: {
                    type: "object",
                    required: ["name"],
                    additionalProperties: false,
                    properties: {
                        name: { type: "string" },
                        context: { type: "object" },
                    },
                },
                functionCall: {
                    type: "object",
                    required: ["call"],
                    additionalProperties: false,
                    properties: {
                        call: { type: "string" },
                        args: { type: "object" },
                    },
                },
                module: {
                    type: "object",
                    required: ["call"],
                    additionalProperties: false,
                    properties: {
                        call: { type: "string" },
                        args: { type: "object" },
                        resultPath: { type: "string" },
                        statusPath: { type: "string" },
                        onResultEvent: { type: "string" },
                    },
                },
                mutation: {
                    type: "object",
                    additionalProperties: false,
                    properties: {
                        id: { type: "string" },
                        statusPath: { type: "string" },
                        optimistic: { type: "object" },
                        timeoutMs: { type: "number" },
                    },
                },
                requiresPermission: {
                    oneOf: [
                        { type: "string", enum: [...STANDARD_PERMISSIONS] },
                        {
                            type: "object",
                            required: ["permission"],
                            additionalProperties: false,
                            properties: {
                                permission: { type: "string" },
                                mode: { type: "string", enum: ["request", "check"] },
                                statusPath: { type: "string" },
                                deniedMessage: { type: "string" },
                            },
                        },
                    ],
                },
                permission: {
                    type: "object",
                    required: ["action"],
                    additionalProperties: false,
                    properties: {
                        action: { type: "string", enum: ["check", "request", "openSettings"] },
                        name: { type: "string" },
                        statusPath: { type: "string" },
                        abortIfDenied: { type: "boolean" },
                    },
                },
            },
        },
    };
    const customProps = collectCustomPropSchemas(
        opts,
        new Set(Object.keys(baseComponentProps)),
        dynamicString,
    );
    const componentItem = {
        type: "object",
        required: ["id", "component"],
        additionalProperties: false,
        properties: {
            ...baseComponentProps,
            ...customProps,
        },
    };

    return {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        title: `ElurA2uiMessagesV${version.replace(".", "_")}`,
        description:
            `Lista plana de mensajes A2UI v${version} sin recursión arbórea (compatible con Structured Outputs). ` +
            `Claves de estilo estrictamente en camelCase; usa "${pathProp}" para bindings de dataModel.`,
        type: "object",
        required: ["surfaceId", "messages"],
        additionalProperties: false,
        properties: {
            surfaceId: { type: "string", minLength: 1 },
            append: { type: "boolean" },
            messages: {
                type: "array",
                minItems: 1,
                items: {
                    type: "object",
                    required: ["version"],
                    additionalProperties: false,
                    properties: {
                        version: { type: "string", enum: [version === "1.0" ? "1.0" : "v0.9"] },
                        createSurface: {
                            type: "object",
                            required: ["surfaceId", "catalogId"],
                            additionalProperties: false,
                            properties: {
                                surfaceId: { type: "string" },
                                catalogId: { type: "string", default: A2UI_BASIC_CATALOG_V1 },
                                sendDataModel: { type: "boolean" },
                                theme: { type: "object" },
                                onMount: { type: "array", items: { type: "object" } },
                                onFocus: { type: "array", items: { type: "object" } },
                                dataModel: { type: "object" },
                                components: { type: "array", items: componentItem },
                            },
                        },
                        requestPermission: {
                            type: "object",
                            required: ["surfaceId", "permission"],
                            additionalProperties: false,
                            properties: {
                                surfaceId: { type: "string" },
                                permission: { type: "string" },
                                mode: { type: "string", enum: ["request", "check"] },
                                statusPath: { type: "string" },
                                deniedMessage: { type: "string" },
                                onResultEvent: { type: "string" },
                            },
                        },
                        updateComponents: {
                            type: "object",
                            required: ["surfaceId", "components"],
                            additionalProperties: false,
                            properties: {
                                surfaceId: { type: "string" },
                                components: { type: "array", items: componentItem },
                            },
                        },
                        updateDataModel: {
                            type: "object",
                            required: ["surfaceId", "path", "value"],
                            additionalProperties: false,
                            properties: {
                                surfaceId: { type: "string" },
                                path: { type: "string" },
                                value: {},
                            },
                        },
                    },
                },
            },
        },
    };
}

function makeOpenAiNullable(schema: Record<string, unknown>): Record<string, unknown> {
    if (Array.isArray(schema.anyOf)) {
        const variants = schema.anyOf as Record<string, unknown>[];
        const hasNull = variants.some((v) => v && v.type === "null");
        return hasNull ? schema : { ...schema, anyOf: [...variants, { type: "null" }] };
    }
    if (typeof schema.type === "string") {
        if (schema.type === "null") return schema;
        if (schema.type === "object") {
            return { anyOf: [schema, { type: "null" }] };
        }
        return { ...schema, type: [schema.type, "null"] };
    }
    if (Array.isArray(schema.type)) {
        const types = schema.type as string[];
        return types.includes("null") ? schema : { ...schema, type: [...types, "null"] };
    }
    return { anyOf: [schema, { type: "null" }] };
}

/** Normaliza un JSON Schema al subconjunto estricto documentado por OpenAI
 *  Structured Outputs (`strict: true`):
 *  - Todo `type: "object"` lleva `additionalProperties: false` y `required`
 *    con el 100 % de las claves de `properties` (los campos opcionales pasan a
 *    aceptar `null`).
 *  - Reemplaza `oneOf` por `anyOf` y elimina keywords no soportadas (`$schema`,
 *    `default`, `minLength`, `minItems`).
 *  - Convierte objetos abiertos sin `properties` (`dataModel`/`context`) a JSON
 *    string y `{}` libre (`value`) a unión escalar explícita. */
function toOpenAiStrictSchema(node: unknown): Record<string, unknown> {
    if (!node || typeof node !== "object" || Array.isArray(node)) {
        return {};
    }
    const src = node as Record<string, unknown>;
    const keys = Object.keys(src);
    if (keys.length === 0) {
        return {
            anyOf: [
                { type: "string" },
                { type: "number" },
                { type: "boolean" },
                { type: "null" },
            ],
        };
    }

    // Open object without declared properties (e.g. arbitrary dataModel/context map)
    if (src.type === "object" && !src.properties) {
        return {
            type: "string",
            description: typeof src.description === "string"
                ? src.description
                : "JSON-encoded object map",
        };
    }

    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(src)) {
        if (k === "$schema" || k === "default" || k === "minLength" || k === "minItems") {
            continue;
        }
        if (k === "oneOf" && Array.isArray(v)) {
            out.anyOf = v.map((item) => toOpenAiStrictSchema(item));
            continue;
        }
        if (k === "anyOf" && Array.isArray(v)) {
            out.anyOf = v.map((item) => toOpenAiStrictSchema(item));
            continue;
        }
        if (k === "items" && v && typeof v === "object") {
            out.items = toOpenAiStrictSchema(v);
            continue;
        }
        if (k === "properties" && v && typeof v === "object" && !Array.isArray(v)) {
            const origReq = new Set(
                Array.isArray(src.required) ? (src.required as string[]) : [],
            );
            const props: Record<string, unknown> = {};
            for (const [pk, pv] of Object.entries(v as Record<string, unknown>)) {
                const strictProp = toOpenAiStrictSchema(pv);
                props[pk] = origReq.has(pk) ? strictProp : makeOpenAiNullable(strictProp);
            }
            out.properties = props;
            out.required = Object.keys(props);
            out.additionalProperties = false;
            continue;
        }
        if (k === "required") {
            // Re-emitted exhaustively from `properties` above.
            continue;
        }
        out[k] = v;
    }
    if (out.type === "object" && out.properties && !Array.isArray(out.required)) {
        out.required = Object.keys(out.properties as Record<string, unknown>);
        out.additionalProperties = false;
    }
    return out;
}

/** Normaliza un JSON Schema al subconjunto aceptado por Gemini `responseSchema`
 *  (OpenAPI 3.0 / `google.ai.generativelanguage.v1beta.Schema`):
 *  - Tipos en MAYÚSCULAS (`OBJECT`, `ARRAY`, `STRING`, `NUMBER`, `BOOLEAN`).
 *  - Todo `OBJECT` tiene `properties` no vacías (los mapas abiertos
 *    `dataModel`/`context` se serializan como `STRING` JSON).
 *  - Sin `$schema`, `additionalProperties`, `default`, `minLength` ni `oneOf`
 *    (`oneOf` → `anyOf`; `{}` libre → `STRING` JSON). */
function stripForGemini(node: unknown): unknown {
    if (Array.isArray(node)) return node.map(stripForGemini);
    if (!node || typeof node !== "object") return node;
    const src = node as Record<string, unknown>;
    const keys = Object.keys(src);
    if (keys.length === 0) {
        return {
            type: "STRING",
            description: "JSON-encoded value (string, number, boolean, or null)",
        };
    }
    if (src.type === "object" && (!src.properties || Object.keys(src.properties as Record<string, unknown>).length === 0)) {
        return {
            type: "STRING",
            description: typeof src.description === "string"
                ? src.description
                : "JSON-encoded object map",
        };
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(src)) {
        if (k === "$schema" || k === "additionalProperties" || k === "default" || k === "minLength") {
            continue;
        }
        if (k === "oneOf" && Array.isArray(v)) {
            out.anyOf = v.map(stripForGemini);
            continue;
        }
        if (k === "type" && Array.isArray(v)) {
            out.type = "STRING";
            continue;
        }
        if (k === "type" && typeof v === "string") {
            out.type = v.toUpperCase();
            continue;
        }
        out[k] = stripForGemini(v);
    }
    return out;
}

/** Normaliza un JSON Schema para Anthropic `tools[].input_schema`:
 *  - Elimina `$schema`, convierte `oneOf` → `anyOf` y reemplaza `{}` libre por
 *    unión explícita escalar/objeto/null. */
function toAnthropicToolSchema(node: unknown): Record<string, unknown> {
    if (!node || typeof node !== "object" || Array.isArray(node)) {
        return {};
    }
    const src = node as Record<string, unknown>;
    if (Object.keys(src).length === 0) {
        return {
            anyOf: [
                { type: "string" },
                { type: "number" },
                { type: "boolean" },
                { type: "object" },
                { type: "null" },
            ],
        };
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(src)) {
        if (k === "$schema") continue;
        if (k === "oneOf" && Array.isArray(v)) {
            out.anyOf = v.map((item) => toAnthropicToolSchema(item));
            continue;
        }
        if (k === "anyOf" && Array.isArray(v)) {
            out.anyOf = v.map((item) => toAnthropicToolSchema(item));
            continue;
        }
        if (k === "items" && v && typeof v === "object") {
            out.items = toAnthropicToolSchema(v);
            continue;
        }
        if (k === "properties" && v && typeof v === "object" && !Array.isArray(v)) {
            const props: Record<string, unknown> = {};
            for (const [pk, pv] of Object.entries(v as Record<string, unknown>)) {
                props[pk] = toAnthropicToolSchema(pv);
            }
            out.properties = props;
            continue;
        }
        out[k] = v;
    }
    return out;
}

function buildGbnfGrammar(opts: SchemaCompileOpts): string {
    const components = collectComponents(opts);
    const styleKeys = (opts.profile ?? "compact") === "compact"
        ? COMPACT_STYLE_KEYS
        : Array.from(STRICT_FLEXBOX_KEYS).sort();
    const version = opts.version ?? "1.0";
    const pathKey = version === "1.0" ? "@path" : "path";
    const quoteLit = (s: string) => `"\\"${s}\\""`;
    const compAlt = components.map(quoteLit).join(" | ");
    const styleAlt = styleKeys.map(quoteLit).join(" | ");
    const verLit = version === "1.0" ? `"\\"1.0\\""` : `"\\"v0.9\\""`;

    const customPropNames: string[] = [];
    if (opts.customCatalogs) {
        const core = new Set([
            "id", "component", "text", "label", "child", "variant", "value",
            "minValue", "maxValue", "steps", "children", "style", "pending", "action",
        ]);
        for (let i = 0; i < opts.customCatalogs.length; i++) {
            const comps = Object.values(opts.customCatalogs[i].components);
            for (let j = 0; j < comps.length; j++) {
                const pKeys = Object.keys(comps[j].props ?? {});
                for (let k = 0; k < pKeys.length; k++) {
                    if (!core.has(pKeys[k]) && customPropNames.indexOf(pKeys[k]) === -1) {
                        customPropNames.push(pKeys[k]);
                    }
                }
            }
        }
    }
    const customFieldRule = customPropNames.length > 0
        ? ` | (${customPropNames.map(quoteLit).join(" | ")}) ws ":" ws (value | path-ref | "[" ws (value ("," ws value)*)? ws "]")`
        : "";

    return [
        "# Elur A2UI Constrained Decoding Grammar (GBNF — ADR-0233)",
        `root ::= "{" ws "\\"surfaceId\\"" ws ":" ws string ("," ws "\\"append\\"" ws ":" ws boolean)? "," ws "\\"messages\\"" ws ":" ws "[" ws message ("," ws message)* ws "]" ws "}"`,
        `message ::= "{" ws "\\"version\\"" ws ":" ws ${verLit} "," ws (create-surface | update-components | update-data) ws "}"`,
        `create-surface ::= "\\"createSurface\\"" ws ":" ws "{" ws "\\"surfaceId\\"" ws ":" ws string "," ws "\\"catalogId\\"" ws ":" ws string ("," ws "\\"components\\"" ws ":" ws "[" ws comp-list ws "]")? ws "}"`,
        `update-components ::= "\\"updateComponents\\"" ws ":" ws "{" ws "\\"surfaceId\\"" ws ":" ws string "," ws "\\"components\\"" ws ":" ws "[" ws comp-list ws "]" ws "}"`,
        `update-data ::= "\\"updateDataModel\\"" ws ":" ws "{" ws "\\"surfaceId\\"" ws ":" ws string "," ws "\\"path\\"" ws ":" ws string "," ws "\\"value\\"" ws ":" ws value ws "}"`,
        `comp-list ::= component ("," ws component)*`,
        `component ::= "{" ws "\\"id\\"" ws ":" ws string "," ws "\\"component\\"" ws ":" ws component-name ("," ws comp-field)* ws "}"`,
        `component-name ::= ${compAlt}`,
        `path-ref ::= "{" ws "\\"${pathKey}\\"" ws ":" ws string ws "}"`,
        `dyn-string ::= string | path-ref`,
        `comp-field ::= ("\\"text\\"" | "\\"label\\"") ws ":" ws dyn-string | ("\\"child\\"" | "\\"variant\\"") ws ":" ws string | "\\"value\\"" ws ":" ws (value | path-ref) | ("\\"minValue\\"" | "\\"maxValue\\"" | "\\"steps\\"") ws ":" ws number | "\\"children\\"" ws ":" ws "[" ws string ("," ws string)* ws "]" | "\\"style\\"" ws ":" ws style-obj | "\\"pending\\"" ws ":" ws boolean | "\\"action\\"" ws ":" ws action-obj${customFieldRule}`,
        `action-obj ::= "{" ws "\\"event\\"" ws ":" ws "{" ws "\\"name\\"" ws ":" ws string ws "}" ws "}"`,
        `style-obj ::= "{" ws (style-kv ("," ws style-kv)*)? ws "}"`,
        `style-kv ::= style-key ws ":" ws (number | string)`,
        `style-key ::= ${styleAlt}`,
        `value ::= string | number | boolean | "null"`,
        `boolean ::= "true" | "false"`,
        `string ::= "\\"" ([^"\\\\\\x00-\\x1f] | "\\\\" (["\\\\/bfnrt] | "u" [0-9a-fA-F]{4}))* "\\""`,
        `number ::= "-"? ([0-9] | [1-9] [0-9]*) ("." [0-9]+)?`,
        `ws ::= [ \\t\\n\\r]*`,
        "",
    ].join("\n");
}

/** Compila el catálogo Elur (+ catálogos custom firmados) al formato de
 *  constrained decoding / Structured Outputs solicitado (ADR-0233 §A1). */
export function compileSduiSchema(
    opts: SchemaCompileOpts,
): Record<string, unknown> | string {
    if (opts.format === "gbnf") {
        return buildGbnfGrammar(opts);
    }
    const base = buildA2uiFlatJsonSchema(opts);
    if (opts.format === "json-schema") return base;
    if (opts.format === "openai") {
        return {
            type: "json_schema",
            json_schema: {
                name: "elur_a2ui_response",
                strict: true,
                schema: toOpenAiStrictSchema(base),
            },
        };
    }
    if (opts.format === "anthropic") {
        return {
            name: "elur_a2ui_publish",
            description: base.description,
            input_schema: toAnthropicToolSchema(base),
        };
    }
    if (opts.format === "gemini") {
        return stripForGemini(base) as Record<string, unknown>;
    }
    throw new Error(`formato de esquema no soportado: ${String(opts.format)}`);
}
