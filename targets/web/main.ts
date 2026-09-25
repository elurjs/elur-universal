// Entry web — el composition root es mountWebApp (ADR-0070): SPA routed
// (applier + ScreenHost + history adapter + swipe-back) o documento
// estático. La hidratación SSR corre por el entry generado
// (gen-ssr-client → hydrateUniversal).

import { mountWebApp } from "../../src/app/web";
import { createApp } from "../../examples/app";

const container = document.getElementById("root")!;
void mountWebApp(createApp(), container);
