// Tipos de elur-kit para el bridge.
// Estos reflejan los tipos reales de @elurjs/kit (src/router/route-scanner.ts).
// En la integracion real se importa desde elur-kit directamente.

export interface PageRoute {
    path: string;
    pagePath: string;
    dataPath?: string;
    actionPath?: string;
    layouts: string[];
    loadingPath?: string;
    params: string[];
    optionalCatchAll?: boolean;
    slots?: Record<string, string>;
}

export interface ApiRoute {
    path: string;
    routePath: string;
    params: string[];
}

export interface ScannedRoutes {
    pages: PageRoute[];
    api: ApiRoute[];
    error404?: PageRoute;
    error500?: PageRoute;
}
