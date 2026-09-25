// tests/tck/platform-entry.ts — composition root del TCK de plataforma.
// Usa el modelo público de app (U16/ADR-0070): mountEmbeddedApp lee la cap
// native-list del host y monta el documento — sin wiring a mano.

import { mountEmbeddedApp } from "../../src/app/embedded";
import { createPlatformTckApp } from "./platform";

const { host } = mountEmbeddedApp(createPlatformTckApp());
host.flush();
