// src/sdui/schemaCompiler.ts — compilador de gramáticas y Structured Outputs
// desde el catálogo Elur SDUI/A2UI (ADR-0233 §A1). DOM-free.
// Genera esquemas estrictos para JSON Schema 2020-12, OpenAI Structured Outputs,
// Anthropic Tool Input Schema, Gemini Response Schema y GBNF (llama.cpp).

import { STRICT_FLEXBOX_KEYS } from "../ir/schema";
import { A2UI_BASIC_CATALOG_V1, A2UI_COMPONENTS } from "./a2ui";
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

    const componentItem = {
        type: "object",
        required: ["id", "component"],
        additionalProperties: false,
        properties: {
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
                },
            },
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
                                dataModel: { type: "object" },
                                components: { type: "array", items: componentItem },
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

function stripForGemini(node: unknown): unknown {
    if (Array.isArray(node)) return node.map(stripForGemini);
    if (!node || typeof node !== "object") return node;
    const src = node as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(src)) {
        if (k === "$schema" || k === "additionalProperties" || k === "oneOf" || k === "default") {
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

function buildGbnfGrammar(opts: SchemaCompileOpts): string {
    const components = collectComponents(opts);
    const styleKeys = (opts.profile ?? "compact") === "compact"
        ? COMPACT_STYLE_KEYS
        : Array.from(STRICT_FLEXBOX_KEYS).sort();
    const version = opts.version ?? "1.0";
    const quoteLit = (s: string) => `"\\"${s}\\""`;
    const compAlt = components.map(quoteLit).join(" | ");
    const styleAlt = styleKeys.map(quoteLit).join(" | ");
    const verLit = version === "1.0" ? `"\\"1.0\\""` : `"\\"v0.9\\""`;

    return [
        "# Elur A2UI Constrained Decoding Grammar (GBNF — ADR-0233)",
        `root ::= "{" ws "\\"surfaceId\\"" ws ":" ws string "," ws "\\"messages\\"" ws ":" ws "[" ws message ("," ws message)* ws "]" ws "}"`,
        `message ::= "{" ws "\\"version\\"" ws ":" ws ${verLit} "," ws (create-surface | update-components | update-data) ws "}"`,
        `create-surface ::= "\\"createSurface\\"" ws ":" ws "{" ws "\\"surfaceId\\"" ws ":" ws string "," ws "\\"catalogId\\"" ws ":" ws string ("," ws "\\"components\\"" ws ":" ws "[" ws comp-list ws "]")? ws "}"`,
        `update-components ::= "\\"updateComponents\\"" ws ":" ws "{" ws "\\"surfaceId\\"" ws ":" ws string "," ws "\\"components\\"" ws ":" ws "[" ws comp-list ws "]" ws "}"`,
        `update-data ::= "\\"updateDataModel\\"" ws ":" ws "{" ws "\\"surfaceId\\"" ws ":" ws string "," ws "\\"path\\"" ws ":" ws string "," ws "\\"value\\"" ws ":" ws value ws "}"`,
        `comp-list ::= component ("," ws component)*`,
        `component ::= "{" ws "\\"id\\"" ws ":" ws string "," ws "\\"component\\"" ws ":" ws component-name ("," ws comp-field)* ws "}"`,
        `component-name ::= ${compAlt}`,
        `comp-field ::= ("\\"text\\"" | "\\"label\\"" | "\\"child\\"" | "\\"variant\\"") ws ":" ws string | "\\"children\\"" ws ":" ws "[" ws string ("," ws string)* ws "]" | "\\"style\\"" ws ":" ws style-obj | "\\"pending\\"" ws ":" ws boolean`,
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
            input_schema: base,
        };
    }
    if (opts.format === "gemini") {
        return stripForGemini(base) as Record<string, unknown>;
    }
    throw new Error(`formato de esquema no soportado: ${String(opts.format)}`);
}
