// App nativa de Mareas: una sola tabla de rutas — la generada desde
// app/ (routes.gen.ts, ADR-0133) que también sirve el SSR web. Ya no se
// mantiene una segunda tabla a mano.
import { createRouter } from "../../src/router";
import { routes, shells } from "./routes.gen";

export { routes, shells };

export function createMareasApp() {
    const router = createRouter({ routes, shells });
    return { router, routes, shells, handlers: {} };
}
