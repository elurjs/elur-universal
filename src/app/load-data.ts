// src/app/load-data.ts — loader SPA por defecto para hosts embebidos
// (ADR-0209). Espejo de defaultWebLoadData: GET al endpoint de datos
// con `?url=<entry>`; !ok lanza para que ScreenHost reporte el error y
// la entry monte degradada (V08), nunca un fallo silencioso.
//
// El endpoint sale de `meta.dataPath` de la ruta; sin él se usa
// `/__elur-js/data`. La URL relativa se resuelve con `baseUrl`
// (setHttpBaseUrl / elur.app.json) o `location.origin` en web.

import { universalFetch } from "../native/http";

export interface DefaultLoadDataArgs {
    /** URL lógica de la entry (match.url). */
    url: string;
    /** Endpoint declarado por la ruta (`meta.dataPath`). */
    dataPath?: string;
}

/** Loader por defecto de `mountEmbeddedApp` (y de cualquier host que
 *  quiera el mismo contrato que la web). */
export async function defaultEmbeddedLoadData(
    args: DefaultLoadDataArgs,
): Promise<unknown> {
    const path = args.dataPath && args.dataPath.length > 0
        ? args.dataPath
        : "/__elur-js/data";
    const sep = path.indexOf("?") >= 0 ? "&" : "?";
    const target = `${path}${sep}url=${encodeURIComponent(args.url)}`;
    const res = await universalFetch(target);
    if (!res.ok) {
        throw new Error(
            `[elur] loadData ${args.url}: HTTP ${res.status}`);
    }
    const body = await res.json() as { data?: unknown };
    return body.data;
}
