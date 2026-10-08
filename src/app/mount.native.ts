// mountApp — impl de todo target embebido (ADR-0101). El resolver de
// build elige este archivo para `import "./mount"` bajo cualquier
// --platform nativa (orden: .<plat> → .native → base); una plataforma
// que difiera añade su mount.<plat>.ts. Envuelve mountEmbeddedApp:
// flush del bridge incluido — el consumidor no conoce el host.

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
