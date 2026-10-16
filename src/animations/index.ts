// Capa 6 — worklets (ADR-0025). DOM-free: corre en V8/QJS/Hermes.
import { setContinuousWrapper } from "../ir/ui";
import { setWorkletDriver } from "../reconciler/reconciler";
import { animate, coalesceContinuous } from "./runner";
import type { Worklet, WorkletTiming } from "./worklet";

// Los handlers `.worklet` del ui`` se envuelven con coalesce-al-frame
// (§6.3.3), y el prop `animate={{worklet, timing}}` se conduce con el
// runner instalado atado al ciclo de vida del nodo. Side-effects al
// importar el módulo: sin animations cargado, los fallbacks son
// entrega directa y prop omitido del wire respectivamente.
setContinuousWrapper(coalesceContinuous);
setWorkletDriver((wk, timing) => animate(wk as Worklet, timing as WorkletTiming));

export * from "./worklet";
export * from "./workletForm";
export * from "./runner";
export * from "./compose";
export * from "./uiBindings";
export * from "./scrollWorklets";
export * from "./gestureWorklets";
export * from "./bindWorklets";
export * from "./uiRunner";
