// Capa 6 — worklets (ADR-0025). DOM-free: corre en V8/QJS/Hermes.
import { setContinuousWrapper } from "../ir/ui";
import { coalesceContinuous } from "./runner";

// Los handlers `.worklet` del ui`` se envuelven con coalesce-al-frame
// (§6.3.3). Side-effect al importar el módulo: sin animations cargado,
// el fallback es entrega directa.
setContinuousWrapper(coalesceContinuous);

export * from "./worklet";
export * from "./runner";
