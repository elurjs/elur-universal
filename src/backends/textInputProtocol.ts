// Protocolo composition-safe de text input (ADR-0109) — DOM-free.
//
// PROBLEMA: mientras un IME compone (CJK, autocorrección, predicción),
// el texto es PROVISIONAL — un `setText`/`value=` programático destruye
// el tramo en composición y rompe el IME. La app que hace eco
// (signal→value) se dispara a sí misma.
//
// CONTRATO:
//   1. El host reporta el ciclo de composición por el evento
//      `composition` ({phase:"start"|"update"|"end", text}) además del
//      flag `composing` en cada `input` (provisional=true).
//   2. Escrituras programáticas de `value` mientras hay composición
//      activa SE DIFIEREN — nunca pisan el tramo provisional. La última
//      gana; se aplica al `end` (o al primer input con composing=false).
//   3. El evento `input` con composing=true NO debe disparar escritura
//      de vuelta (eco) — el backend difiere antes de aplicar, así que
//      el eco es inofensivo por construcción.
//   4. `selection` programático durante composición sigue la misma
//      regla de deferral que `value`.
//   5. El origin "program" en el evento input distingue siempre eco de
//      escritura real del usuario.
//
// Este módulo es la implementación de referencia del estado; el backend
// web lo usa directo, el host Kotlin lo re-implementa palabra a palabra
// (mismo archivo de spec — los tests unitarios+parity certifican ambos).

export type CompositionPhase = "start" | "update" | "end";

export interface TextInputProtocol {
    /** ¿Hay composición IME activa ahora mismo? */
    isComposing(): boolean;
    /** Último texto provisional conocido ("" fuera de composición). */
    provisional(): string;
    /** Alimenta una fase de composición — devuelve el valor pendiente a
     *  aplicar tras "end" (o undefined si no hay). */
    onPhase(phase: CompositionPhase, text: string): string | undefined;
    /** Sincroniza desde un evento `input` (flag composing) — para hosts
     *  que no reportan el evento composition dedicado. */
    onInputFlag(composing: boolean, text: string): string | undefined;
    /** Arbitra una escritura programática: "apply" ahora o "defer"
     *  (queda pendiente hasta el fin de composición). */
    onProgramWrite(text: string): "apply" | "defer";
    /** Valor diferido pendiente (último gana). */
    pending(): string | undefined;
    /** Consume y aplica el pendiente — llamar al detectar fin de
     *  composición. Devuelve undefined si no hay. */
    drainPending(): string | undefined;
    /** Reset (detach/rebind de la vista). */
    reset(): void;
}

export function createTextInputProtocol(): TextInputProtocol {
    let composing = false;
    let provisionalText = "";
    let pendingValue: string | undefined;
    return {
        isComposing: () => composing,
        provisional: () => provisionalText,
        onPhase(phase, text) {
            if (phase === "start") {
                composing = true;
                provisionalText = text;
                return undefined;
            }
            if (phase === "update") {
                provisionalText = text;
                return undefined;
            }
            // "end" — la composición termina; el texto final ya quedó en
            // el widget vía IME. Aplicar la escritura diferida si hay.
            composing = false;
            provisionalText = "";
            const p = pendingValue;
            pendingValue = undefined;
            return p;
        },
        onInputFlag(flag, text) {
            if (flag) {
                composing = true;
                provisionalText = text;
                return undefined;
            }
            if (composing) {
                // input con composing=false = commit (sin compositionend
                // explícito en hosts que no lo reportan).
                composing = false;
                provisionalText = "";
                const p = pendingValue;
                pendingValue = undefined;
                return p;
            }
            return undefined;
        },
        onProgramWrite(text) {
            if (!composing) return "apply";
            pendingValue = text;
            return "defer";
        },
        pending: () => pendingValue,
        drainPending() {
            const p = pendingValue;
            pendingValue = undefined;
            return p;
        },
        reset() {
            composing = false;
            provisionalText = "";
            pendingValue = undefined;
        },
    };
}
