// Entry Android — validación R6.2 (segundo contexto UI de worklets).

import { mountEmbeddedApp } from "../../src/app/embedded";
import { createUiwkApp } from "./app";

const { host } = mountEmbeddedApp(createUiwkApp());
host.flush();
