// Kit bridge — convierte ScannedRoutes de elur-kit a tabla universal
// El file-based routing de Kit se convierte en generador de la tabla
// universal en build time. Una sola tabla, un solo matcher.

import type { RouteRecord } from "../router/types";
import type { PageRoute } from "./kit-types";

/**
 * Convierte las PageRoute escaneadas por elur-kit a RouteRecord universales.
 *
 * Sintaxis de Kit: ':slug*' (catch-all con arrays) → se descarta.
 * Sintaxis universal: '*' (captura como string, solo segmento final).
 *
 * El componente se mapea a un import() lazy del pagePath.
 */
export function kitRoutesToUniversal(
    pages: PageRoute[],
    importer?: (path: string) => Promise<any>,
): RouteRecord[] {
    const load = importer ?? ((p: string) => import(/* @vite-ignore */ p));
    return pages.map((page) => {
        const path = kitPathToUniversal(page.path);

        const record: RouteRecord = {
            path,
            component: async () => {
                // En SSR, Kit resuelve el import en servidor (o desde el
                // importer pre-empaquetado). En cliente, el bundler code-splits.
                return load(page.pagePath);
            },
        };

        // Pasar optionalCatchAll de kit al router universal
        if (page.optionalCatchAll) {
            record.optionalCatchAll = true;
        }

        // Mapear page.data.ts como meta para que el loader corra
        if (page.dataPath) {
            record.meta = { ...record.meta, hasLoader: true, dataPath: page.dataPath };
        }

        // Layouts como meta — renderUniversalBody los compone como
        // funciones universales ({children: UIResult}) envolviendo la
        // página. Kit los aplica igual (más internos → más externos).
        if (page.layouts.length > 0) {
            record.meta = { ...record.meta, layouts: page.layouts };
        }

        // Kit 2.5: action/loading/slots viajan en meta para que el
        // handler universal pueda resolverlos sin volver a escanear.
        if (page.actionPath) {
            record.meta = { ...record.meta, actionPath: page.actionPath };
        }
        if (page.loadingPath) {
            record.meta = { ...record.meta, loadingPath: page.loadingPath };
        }
        if (page.slots && Object.keys(page.slots).length > 0) {
            record.meta = { ...record.meta, slots: page.slots };
        }

        return record;
    });
}

/**
 * Convierte un path de Kit a sintaxis universal.
 * Kit usa ':slug*' para catch-all; el router universal tambien soporta ':slug*'
 * (captura como string[] para compatibilidad con kit).
 * ':param' se mantiene igual.
 */
function kitPathToUniversal(path: string): string {
    // La sintaxis ':slug*' ya es compatible directamente con el router universal.
    // No hay conversion necesaria — solo validar que no haya sintaxis invalida.
    return path;
}
