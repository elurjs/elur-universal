// Entry único — composition root de todas las plataformas (ADR-0101).
//
// `import "./mount"` se resuelve por target: mount.android.ts
// (embedded + flush del bridge) o mount.web.ts (DOM, container
// "#root"). Los módulos nativos se auto-declaran al importar el
// paquete (ADR-0100) — la app no escribe nada por plataforma.

import { mountApp } from "../src/app/mount";
import { createApp } from "./app";

void mountApp(createApp());
