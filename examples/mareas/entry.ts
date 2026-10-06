// Composition root nativo de Mareas: importar @elurjs/kv y
// @elurjs/location (vía state.ts) declara los módulos ambientes
// ANTES del mount — routes.gen carga las páginas con import() perezoso
// y sus declareModule llegarían después de la negociación (ADR-0100).
// `persisted()`/createTheme conectan el estado en cuanto el host
// responde — sin wiring manual.
import { mountApp } from "../../src/app/mount";
import { createMareasApp } from "./app";
import "./state";

void mountApp(createMareasApp());
