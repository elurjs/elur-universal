# ADR-0109 — Protocolo composition-safe de text input

Estado: implementado — 2026-10-01. EVENT_CONTRACT_VERSION 1 → 2.

## Contexto

`input` ya llevaba `composing` (isComposing web / SPAN_COMPOSING en
Android), pero faltaba el contrato formal del v5 §4.1/§5.5: el ciclo
de vida completo y, sobre todo, **qué pasa cuando la app escribe
`value` durante la composición** — un setText pisaría el tramo
provisional y rompería el IME (CJK, autocorrección, predicción).

## Decisión

### Evento `composition` en el vocabulario

`{phase: "start"|"update"|"end", text}` — el lifecycle explícito del
tramo provisional, además del flag `composing` en `input` (que queda
como el indicador por-carácter).

- Web: `compositionstart`/`update`/`end` del DOM → attach-event
  "composition" instala los tres listeners + el guard de deferral.
- Android: transiciones del `SPAN_COMPOSING` en el watcher del
  EditText (false→true = start; true→true = update; true→false = end).

### Escritura programática diferida

**Regla contractual** (`src/backends/textInputProtocol.ts` — spec
normativa DOM-free, re-implementada en Kotlin en el renderer):

- `value`/`selection` programáticos durante composición activa →
  **defer**: la última gana y se aplica en el `end` (o al primer
  `input` con `composing=false` — hosts sin evento dedicado).
- El eco (input→signal→value) es inofensivo por construcción: el
  backend nunca aplica la escritura dentro del tramo.
- `origin:"program"` sigue distinguiendo eco de escritura real.

### Implementación

- `textInputProtocol.ts`: máquina de estados pura
  (`onPhase`/`onInputFlag`/`onProgramWrite`/`drainPending`) — el
  backend web la usa directo; Android re-implementa la misma tabla en
  `ElurRenderer` (`inputChannels`/`compositionChannels`/
  `pendingProgramValues` + watcher compartido).
- attach/detach independiente de `input` y `composition`: canales
  por evento sobre UN watcher — ningún detach rompe al otro.

### Cobertura

- `tests/unit/test-text-input-protocol.test.ts` — máquina + web
  composition events (jsdom).
- `tests/parity/text-input-protocol.js` — misma máquina en qjs/Hermes
  (12/12 qjs).
- Android: canales + deferral en `ElurRenderer` — compile verde; la
  certificación del IME real requiere device (fuera de scope de CI).

## Edge cases documentados

- `compositionend` sin `input` posterior → el drain ocurre en la
  transición, no espera otro evento.
- Escrituras múltiples durante una composición → solo la última aplica
  (no hay cola de pendientes).
- `selection` durante composición se difiere con `value` (mismo drain).
- Host sin evento composition → `onInputFlag(false)` drena igual.
