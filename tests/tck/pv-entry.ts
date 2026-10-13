// tests/tck/pv-entry.ts — composition root del TCK de platform-view
// (ADR-0181). El bundle se genera como elurTckPv.js → el host registra
// el módulo tck (y su ElurPlatformViewSource) por el prefijo elurTck*.
import { mountEmbeddedApp } from "../../src/app/embedded";
import { createPvTckApp } from "./pv";

const { host } = mountEmbeddedApp(createPvTckApp());
host.flush();
