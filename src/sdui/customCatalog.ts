// src/sdui/customCatalog.ts — catálogos de dominio extensibles y firmados
// (ADR-0233 / ADR-0222 §A6). DOM-free. Permite registrar componentes nativos
// propios con esquema, `allowedParents`/`allowedChildren`, `fallback` y
// verificación Ed25519 del manifiesto de catálogo.

import { diagnostic, type Diagnostic } from "./diagnostics";
import { jcsStringify } from "./jcs";
import type { RichNode } from "./lower";
import {
    checkSigShape, checkTrustedSigner, type SduiSig, type VerifyFn,
} from "./sign";

export const CATALOG_SIG_DOMAIN = "elur.catalog.v1\0";

export type CatalogPropSpec = {
    type: "string" | "number" | "boolean" | "object" | "array" | "any";
    enum?: (string | number | boolean)[];
    description?: string;
};

export type CatalogComponentSchema = {
    name: string;
    description?: string;
    props: Record<string, CatalogPropSpec>;
    required?: string[];
    allowedParents?: string[];
    allowedChildren?: string[];
    /** Fallback declarativo para clientes antiguos que no implementen el componente. */
    fallback?: RichNode;
};

/** Manifiesto de catálogo externo firmado con Ed25519 (ADR-0233). */
export type SignedCatalogManifest = {
    version: 1;
    catalogId: string;
    catalogVersion: string;
    aud?: string;
    components: Record<string, CatalogComponentSchema>;
    sig?: SduiSig;
};

export type CustomComponentRenderer = (
    props: Record<string, unknown>,
    children: RichNode[],
) => RichNode;

export type RegisteredCatalogComponent = {
    catalogId: string;
    schema: CatalogComponentSchema;
    render?: CustomComponentRenderer;
};

/** Helper declarativo para definir un componente de catálogo de dominio. */
export function defineCatalogComponent(
    schema: CatalogComponentSchema,
    render?: CustomComponentRenderer,
): { schema: CatalogComponentSchema; render?: CustomComponentRenderer } {
    return { schema, render };
}

/** Payload canónico firmado de un `SignedCatalogManifest` (sin `sig`). */
export function catalogManifestSigPayload(manifest: SignedCatalogManifest): string {
    const rest: Record<string, unknown> = {};
    const entries = Object.entries(manifest as Record<string, unknown>);
    for (let i = 0; i < entries.length; i++) {
        if (entries[i][0] !== "sig") rest[entries[i][0]] = entries[i][1];
    }
    return CATALOG_SIG_DOMAIN + jcsStringify(rest);
}

/** Verifica forma y firma Ed25519 de un `SignedCatalogManifest`. */
export async function verifyCatalogManifest(
    manifest: SignedCatalogManifest,
    verify: VerifyFn,
    trusted?: Record<string, string> | string[],
    expectedAud?: string,
): Promise<{ ok: boolean; diagnostics: Diagnostic[] }> {
    const diags: Diagnostic[] = [];
    if (!manifest || typeof manifest !== "object" || manifest.version !== 1 ||
        typeof manifest.catalogId !== "string" || manifest.catalogId.length === 0 ||
        typeof manifest.catalogVersion !== "string" ||
        !manifest.components || typeof manifest.components !== "object") {
        return {
            ok: false,
            diagnostics: [diagnostic("sdui.catalog.shape", "schema", "error",
                "SignedCatalogManifest inválido")],
        };
    }
    if (expectedAud && manifest.aud !== expectedAud) {
        diags.push(diagnostic("sdui.ctx.aud", "intent-auth", "error",
            `catalog aud="${String(manifest.aud)}" !== "${expectedAud}"`));
    }
    diags.push(...checkSigShape({ sdui: 2, doc: {}, sig: manifest.sig }, true));
    if (diags.length > 0) return { ok: false, diagnostics: diags };

    const sig = manifest.sig!;
    let valid = false;
    try {
        valid = await verify(catalogManifestSigPayload(manifest), sig);
    } catch {
        valid = false;
    }
    if (!valid) {
        diags.push(diagnostic("sdui.sig.invalid", "intent-auth", "error",
            "firma inválida en SignedCatalogManifest"));
    }
    if (valid && trusted) {
        diags.push(...checkTrustedSigner(sig, trusted));
    }
    return { ok: valid && diags.length === 0, diagnostics: diags };
}

export type CatalogRegistry = {
    registerComponent(
        catalogId: string,
        schema: CatalogComponentSchema,
        render?: CustomComponentRenderer,
    ): void;
    registerManifest(manifest: SignedCatalogManifest): void;
    resolve(catalogId: string, componentName: string): RegisteredCatalogComponent | null;
    supportedCatalogIds(): string[];
    listManifests(): SignedCatalogManifest[];
    validateParentChild(
        catalogId: string,
        parentComponent: string,
        childComponent: string,
    ): Diagnostic | null;
};

/** Registry en memoria de catálogos de dominio y componentes custom. */
export function createCatalogRegistry(): CatalogRegistry {
    const catalogs = new Map<string, Map<string, RegisteredCatalogComponent>>();
    const manifests = new Map<string, SignedCatalogManifest>();

    const registerComponent = (
        catalogId: string,
        schema: CatalogComponentSchema,
        render?: CustomComponentRenderer,
    ): void => {
        let map = catalogs.get(catalogId);
        if (!map) {
            map = new Map();
            catalogs.set(catalogId, map);
        }
        map.set(schema.name, { catalogId, schema, render });
    };

    const registerManifest = (manifest: SignedCatalogManifest): void => {
        manifests.set(manifest.catalogId, manifest);
        const entries = Object.values(manifest.components);
        for (let i = 0; i < entries.length; i++) {
            const c = entries[i];
            const existing = catalogs.get(manifest.catalogId)?.get(c.name);
            registerComponent(manifest.catalogId, c, existing?.render);
        }
    };

    const resolve = (
        catalogId: string,
        componentName: string,
    ): RegisteredCatalogComponent | null =>
        catalogs.get(catalogId)?.get(componentName) ?? null;

    const validateParentChild = (
        catalogId: string,
        parentComponent: string,
        childComponent: string,
    ): Diagnostic | null => {
        const parent = resolve(catalogId, parentComponent)?.schema;
        const child = resolve(catalogId, childComponent)?.schema;
        if (parent?.allowedChildren && parent.allowedChildren.length > 0 &&
            !parent.allowedChildren.includes(childComponent)) {
            return diagnostic(
                "sdui.a2ui.hierarchy",
                "schema",
                "error",
                `componente "${parentComponent}" no admite hijo "${childComponent}"`,
                { expected: parent.allowedChildren.join(" | "), actual: childComponent },
            );
        }
        if (child?.allowedParents && child.allowedParents.length > 0 &&
            !child.allowedParents.includes(parentComponent)) {
            return diagnostic(
                "sdui.a2ui.hierarchy",
                "schema",
                "error",
                `componente "${childComponent}" solo puede montarse bajo ${child.allowedParents.join(" | ")}`,
                { expected: child.allowedParents.join(" | "), actual: parentComponent },
            );
        }
        return null;
    };

    return {
        registerComponent,
        registerManifest,
        resolve,
        supportedCatalogIds: () => Array.from(catalogs.keys()),
        listManifests: () => {
            const out: SignedCatalogManifest[] = [];
            catalogs.forEach((compMap, catalogId) => {
                const m = manifests.get(catalogId);
                if (m) {
                    out.push(m);
                } else {
                    const comps: Record<string, CatalogComponentSchema> = {};
                    compMap.forEach((v, k) => { comps[k] = v.schema; });
                    out.push({
                        version: 1,
                        catalogId,
                        catalogVersion: "1.0.0",
                        components: comps,
                    });
                }
            });
            return out;
        },
        validateParentChild,
    };
}
