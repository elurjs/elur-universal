// tests/tck/events-entry.ts — composition root del TCK de eventos (ADR-0179).
import { mountEmbeddedApp } from "../../src/app/embedded";
import { createEventsTckApp } from "./events";

const { host } = mountEmbeddedApp(createEventsTckApp());
host.flush();
