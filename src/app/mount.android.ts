// mountApp — impl del target embebido (ADR-0101). El resolver de
// build elige este archivo para `import "./mount"` bajo
// --platform android (orden: .android → .native → base). Envuelve
// mountEmbeddedApp: flush del bridge incluido — el consumidor no
// conoce el host.

import { mountEmbeddedApp } from "./embedded";
import type { AppDefinition, MountAppOptions, MountedApp } from "./types";

export async function mountApp(
    app: AppDefinition,
    opts: MountAppOptions = {},
): Promise<MountedApp> {
    const handle = mountEmbeddedApp(app, opts);
    handle.host.flush();
    await handle.ready;
    return handle;
}
