// Tabla de rutas de Mareas para el host nativo — las mismas pantallas
// que sirven las páginas file-based del SSR web (examples/mareas/app/).
import { createRouter, defineRoutes, defineShells } from "../../src/router";
import { portsScreen } from "./screens/ports";
import { portScreen } from "./screens/port";
import { settingsScreen } from "./screens/settings";

export const routes = defineRoutes([
    { path: "/", shell: "main", component: async () => ({ default: portsScreen }) },
    { path: "/puerto/:id", shell: "main", component: async () => ({ default: portScreen }) },
    { path: "/ajustes", shell: "main", component: async () => ({ default: settingsScreen }) },
]);

export const shells = defineShells([{ id: "main", kind: "stack" }]);

export function createMareasApp() {
    const router = createRouter({ routes, shells });
    return { router, routes, shells, handlers: {} };
}
