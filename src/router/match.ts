// Router Universal — Matcher (Capa 1, DOM-free)
// Matching por especificidad: literal = 2, param = 1, wildcard = 0.
// Sintaxis soportada (superset de elur-kit):
//   ':param'        — param dinamico (captura como string)
//   '*'             — catch-all anonimo (captura como params["*"] = string)
//   ':slug*'        — catch-all nombrado (captura como params["slug"] = string[])
//                    Compatible con elur-kit's [...slug] → :slug*
//   Optional catch-all se maneja via el flag optionalCatchAll en RouteRecord.

import type { RouteMatch, RouteRecord } from "./types";

type SegmentKind = "literal" | "param" | "wildcard" | "catchall";

type CompiledSegment = {
    kind: SegmentKind;
    value: string;       // literal: el texto; param: el nombre; wildcard/catchall: el nombre
};

type CompiledRoute = {
    record: RouteRecord;
    segments: CompiledSegment[];
    specificity: number;
    optionalCatchAll: boolean;
};

/** Decodifica un segmento URI de forma segura (fallback al raw si %ZZ invalido). */
function safeDecode(segment: string): string {
    try {
        return decodeURIComponent(segment);
    } catch {
        return segment;
    }
}

/** Compila un path a segmentos tipados y calcula su especificidad. */
function compileRoute(record: RouteRecord): CompiledRoute {
    const rawSegments = record.path.split("/").filter(Boolean);
    const segments: CompiledSegment[] = [];
    let specificity = 0;

    for (const seg of rawSegments) {
        if (seg === "*") {
            // Wildcard anonimo: solo valido como segmento final
            segments.push({ kind: "wildcard", value: "" });
            // specificity += 0 (wildcard no suma)
        } else if (seg.endsWith("*") && seg.startsWith(":")) {
            // Catch-all nombrado: ':slug*' (sintaxis de elur-kit)
            segments.push({ kind: "catchall", value: seg.slice(1, -1) });
            // specificity += 0 (catch-all no suma, igual que elur-kit)
        } else if (seg.startsWith(":")) {
            segments.push({ kind: "param", value: seg.slice(1) });
            specificity += 1;
        } else {
            segments.push({ kind: "literal", value: seg });
            specificity += 2;
        }
    }

    return { segments, specificity, record, optionalCatchAll: record.optionalCatchAll ?? false };
}

/** Compila una lista de RouteRecord a CompiledRoute[], ordenadas por especificidad descendente. */
export function compileRoutes(records: RouteRecord[]): CompiledRoute[] {
    return records
        .map((r) => compileRoute(r))
        .sort((a, b) => b.specificity - a.specificity);
}

/** Parsea un query string a un Record<string, string>.
 *  DOM-free: sin URLSearchParams (ausente en QuickJS/Hermes embebidos).
 *  Semantica x-www-form-urlencoded: '+' es espacio, pares sin '=' valen "",
 *  claves duplicadas conservan el ultimo valor. */
export function parseQuery(qs: string): Record<string, string> {
    const query: Record<string, string> = {};
    if (!qs) return query;
    const s = qs.charCodeAt(0) === 0x3f ? qs.slice(1) : qs;
    for (const pair of s.split("&")) {
        if (!pair) continue;
        const eq = pair.indexOf("=");
        const rawKey = eq === -1 ? pair : pair.slice(0, eq);
        const rawVal = eq === -1 ? "" : pair.slice(eq + 1);
        query[safeDecode(rawKey.replace(/\+/g, " "))] =
            safeDecode(rawVal.replace(/\+/g, " "));
    }
    return query;
}

/** Serializa un Record a query string (DOM-free: sin URLSearchParams). */
export function stringifyQuery(query: Record<string, string>): string {
    const parts: string[] = [];
    for (const key of Object.keys(query)) {
        parts.push(
            `${encodeURIComponent(key)}=${encodeURIComponent(query[key])}`);
    }
    return parts.join("&");
}

/** Separa una URL en pathname y query string. */
export function splitUrl(url: string): { pathname: string; query: string } {
    const idx = url.indexOf("?");
    if (idx === -1) return { pathname: url, query: "" };
    return { pathname: url.slice(0, idx), query: url.slice(idx + 1) };
}

/**
 * Resuelve una URL contra una lista de rutas compiladas.
 * Retorna un RouteMatch o undefined si no hay match.
 */
export function matchUrl(
    url: string,
    compiled: CompiledRoute[],
): RouteMatch | undefined {
    const { pathname, query } = splitUrl(url);
    const requestSegments = pathname.split("/").filter(Boolean).map(safeDecode);
    const queryRecord = parseQuery(query);

    for (const route of compiled) {
        const match = tryMatch(requestSegments, route);
        if (match) {
            return {
                path: route.record.path,
                url: pathname + (query ? "?" + query : ""),
                params: match,
                query: queryRecord,
                meta: route.record.meta,
            };
        }
    }

    return undefined;
}

function tryMatch(
    requestSegments: string[],
    route: CompiledRoute,
): Record<string, string | string[]> | undefined {
    const params: Record<string, string | string[]> = {};
    const routeSegs = route.segments;
    let i = 0;

    for (let r = 0; r < routeSegs.length; r++) {
        const routeSeg = routeSegs[r];

        if (routeSeg.kind === "wildcard") {
            // '*' captura el resto como string (no como array)
            const rest = requestSegments.slice(i);
            params["*"] = rest.join("/");
            return params;
        }

        if (routeSeg.kind === "catchall") {
            // ':slug*' captura el resto como string[] (compatibilidad con elur-kit)
            const rest = requestSegments.slice(i);
            if (rest.length === 0 && !route.optionalCatchAll) return undefined;
            params[routeSeg.value] = rest;
            return params;
        }

        if (routeSeg.kind === "param") {
            const reqSeg = requestSegments[i];
            if (reqSeg === undefined) return undefined;
            params[routeSeg.value] = reqSeg;
            i++;
            continue;
        }

        // literal
        if (routeSeg.value !== requestSegments[i]) return undefined;
        i++;
    }

    // Todos los segmentos deben consumirse (a menos que la ruta sea '/')
    if (i !== requestSegments.length) return undefined;
    return params;
}

/** Resuelve una URL sin navegar. Usa compileRoutes + matchUrl. */
export function resolve(
    url: string,
    records: RouteRecord[],
): RouteMatch | undefined {
    const compiled = compileRoutes(records);
    return matchUrl(url, compiled);
}
