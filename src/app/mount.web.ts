// mountApp — impl del target web (ADR-0101). El resolver de build
// elige este archivo para `import "./mount"` bajo --platform web.
// Envuelve mountWebApp: container por convención "#root".

import { mountWebApp } from "./web";
import type { AppDefinition, MountAppOptions, MountedApp } from "./types";

export async function mountApp(
    app: AppDefinition,
    opts: MountAppOptions = {},
): Promise<MountedApp> {
    const sel = opts.container ?? "#root";
    const el = typeof sel === "string"
        ? document.querySelector<HTMLElement>(sel)
        : sel;
    if (!el) {
        throw new Error(
            `[elur] mountApp: container '${sel}' no encontrado en el DOM`);
    }
    return mountWebApp(app, el, opts);
}
