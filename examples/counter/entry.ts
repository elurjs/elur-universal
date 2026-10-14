// Composition root nativo del contador — mismo patrón que
// examples/mareas/entry.ts (mount.<plataforma>.ts resuelto por target,
// ADR-0101).
import { mountApp } from "../../src/app/mount";
import { createCounterApp } from "./app";

void mountApp(createCounterApp());
