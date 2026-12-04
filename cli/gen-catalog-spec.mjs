#!/usr/bin/env node
// cli/gen-catalog-spec.mjs — genera y verifica spec/catalog.v1.json como
// fuente única de verdad para servidores Go, TypeScript, JavaScript y TCK
// (ADR-0230). Uso: bun cli/gen-catalog-spec.mjs [--check]

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { ELEMENT_CATALOG } from "../src/ir/catalog.ts";
import {
    CAPABILITY_PLATFORMS, IR_VERSION, PROPS_CAPABILITY, STRICT_FLEXBOX_KEYS,
} from "../src/ir/schema.ts";
import { SEMANTIC_PROPS, SEMANTICS_VERSION } from "../src/ir/semantics.ts";
import {
    A2UI_BASIC_CATALOG, A2UI_BASIC_CATALOG_V1, A2UI_CATALOG_SPEC,
    A2UI_COMPONENTS, A2UI_ICON_NAMES, A2UI_VERSIONS, A2UI_WIRE_VERSION,
    EXPR_OPS, EXPR_SIGNATURES, SDUI_SUPPORTED_VERSIONS, SDUI_VERSION,
    SIG_DOMAINS,
} from "../src/sdui/index.ts";

export const SDUI_GATEWAY_VERSION = 1;

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "..");
const outPath = join(root, "spec/catalog.v1.json");
const checkOnly = process.argv.includes("--check");

export function buildCatalogSpec() {
    return {
        $schema: "https://elurjs.dev/schemas/catalog.v1.schema.json",
        catalogVersion: 1,
        versions: {
            ir: IR_VERSION,
            semantics: SEMANTICS_VERSION,
            sdui: SDUI_VERSION,
            sduiSupported: [...SDUI_SUPPORTED_VERSIONS],
            a2uiWire: A2UI_WIRE_VERSION,
            gateway: SDUI_GATEWAY_VERSION,
        },
        platforms: [...CAPABILITY_PLATFORMS],
        crypto: {
            algorithms: ["ed25519"],
            canonicalization: "RFC 8785 (JCS)",
            binaryMediaType: "application/elur-sdui+cbor",
            domains: { ...SIG_DOMAINS },
        },
        elements: ELEMENT_CATALOG,
        propsCapability: PROPS_CAPABILITY,
        styleKeys: Array.from(STRICT_FLEXBOX_KEYS).sort(),
        semanticProps: Object.keys(SEMANTIC_PROPS).sort(),
        expr: {
            ops: [...EXPR_OPS],
            signatures: EXPR_SIGNATURES,
        },
        a2ui: {
            versions: [...A2UI_VERSIONS],
            basicCatalogs: {
                "0.9": A2UI_BASIC_CATALOG,
                "1.0": A2UI_BASIC_CATALOG_V1,
            },
            components: [...A2UI_COMPONENTS],
            icons: [...A2UI_ICON_NAMES],
            spec: A2UI_CATALOG_SPEC,
        },
    };
}

if (resolve(process.argv[1] ?? "") === resolve(fileURLToPath(import.meta.url))) {
    const json = JSON.stringify(buildCatalogSpec(), null, 2) + "\n";
    if (checkOnly) {
        if (!existsSync(outPath)) {
            console.error("[catalog-sync] falta spec/catalog.v1.json — ejecuta `bun run gen:catalog-spec`");
            process.exit(1);
        }
        const cur = readFileSync(outPath, "utf8");
        if (cur !== json) {
            console.error("[catalog-sync] spec/catalog.v1.json desincronizado — ejecuta `bun run gen:catalog-spec`");
            process.exit(1);
        }
        console.log("[catalog-sync] OK — spec/catalog.v1.json sincronizado");
        process.exit(0);
    }
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, json);
    console.log(`[catalog-spec] → ${outPath} (${Buffer.byteLength(json)} bytes)`);
}
