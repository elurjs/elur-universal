// Entry Android — feed con imágenes remotas (validación ADR-0035).

import { mountEmbeddedApp } from "../../src/app/embedded";
import { createFeedStressApp } from "./app";

const { host } = mountEmbeddedApp(createFeedStressApp());
host.flush();
