// Entry Android — validación A (nested-stack UX + deeplink E2E).

import { mountEmbeddedApp } from "../../src/app/embedded";
import { createNavApp } from "./app";

const { host } = mountEmbeddedApp(createNavApp());
host.flush();
