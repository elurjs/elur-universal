// mountApp — composition root único (ADR-0101).
//
// En bundles de plataforma este archivo NO se emite: el resolver de
// cli/platform-plugin.mjs redirige `import "./mount"` (o el subpath
// `@elurjs/universal/app/mount`) al sibling `mount.<plataforma>.ts`
// antes de leer este — la impl correcta entra al grafo y la ajena no.
//
// Este archivo es el shim de resolución en tiempo de ejecución para
// contextos sin bundler de plataforma (tsc, vitest, node): detecta el
// host por globals — ElurBridge* = embebido; en su defecto, web/DOM.

import { mountApp as mountAppAndroid } from "./mount.android";
import { mountApp as mountAppWeb } from "./mount.web";
import type { AppDefinition, MountAppOptions, MountedApp } from "./types";

export function mountApp(
    app: AppDefinition,
    opts: MountAppOptions = {},
): Promise<MountedApp> {
    const g = globalThis as Record<string, unknown>;
    if (typeof g.ElurBridge !== "undefined" ||
        typeof g.ElurBridgeHermes !== "undefined") {
        return mountAppAndroid(app, opts);
    }
    return mountAppWeb(app, opts);
}
