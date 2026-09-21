# ADR-0047 — Envelope de evento normalizado (web ≡ Android)

## Estado

Aceptado — 2026-09-21.

## Contexto

La auditoría (§11, V14) demostró que cada plataforma entregaba los
eventos de app en una forma distinta:

- **Web**: el handler recibía el `Event` DOM crudo — la app leía
  `e.target.value`, `e.target.checked`, `e.target.selectionStart`.
  Nada de eso existe en Android: el mismo handler debía parsear strings
  sueltos (`"true"`, `"3,5"`) que llegaban por el bridge.
- **Android**: `callEventHandler` enviaba payloads heterogéneos por
  evento (un string, un JSON parcial, nada) sin versión ni origen —
  un `setText` programático era indistinguible de un gesto real.
- El vocabulario de eventos no era contrato: `input` significaba cosas
  distintas en cada backend y los ejemplos llevaban helpers
  (`textOf`/`boolOf`) para convivir con ambas formas.

La consecuencia: "la misma app corre en web y Android" era falso en la
superficie más usada — los handlers de evento.

## Decisión

### 1. Envelope único — `EventEnvelope`

Toda entrega de evento a la app usa la MISMA forma:

```ts
{ v: 1, event: EventName, origin: "user" | "program",
  ts: number, data: EventDataMap[EventName] }
```

`src/events.ts` es el contrato DOM-free (`makeEnvelope`,
`parseEnvelope`, `EVENT_CONTRACT_VERSION=1`). Los backends normalizan
el evento nativo ANTES de invocar el handler: la app nunca ve el
`Event` DOM ni parsea strings del bridge.

### 2. `origin` declarado, nunca inferido

`"user"` = gesto/IME real; `"program"` = mutación programática que el
host no pudo suprimir del todo (ej. `SeekBar.fromUser=false`). Los
backends lo rellenan honestamente — en web un set programático no
dispara el listener DOM, en Android el `setText` programático lleva
tag-sentinela `"elur-program"` para declararse.

### 3. Payload tipado por vocabulario — `EventDataMap`

| evento   | data                                        |
|----------|---------------------------------------------|
| press    | `{}`                                        |
| input    | `{text, progress?, composing}` — progress solo en sliders |
| change   | `{checked}`                                 |
| scroll   | `{y, vh}` — unidades lógicas                 |
| select   | `{start, end}`                              |
| focus/blur | `{}`                                      |

`composing` refleja composición IME en curso (`InputEvent.isComposing`
en web) — la app decide si el texto es provisional.

### 4. Fail-closed en `parseEnvelope`

El parser exige los 5 campos del contrato (`v` exacto, `event` string,
`origin` ∈ {user,program}, `ts` numérico, `data` objeto). Devuelve
`null` — nunca throw — y el lado JS de Android deja pasar el payload
crudo solo para handlers de plataforma (`__elur_*`) que no son eventos
de app.

### 5. `ts` = reloj del host

Web usa `Date.now()`; Android `SystemClock.uptimeMillis()`. El campo es
comparable entre eventos de la misma plataforma — ordenar entregas
coalesced — no entre plataformas.

## Alternativas descartadas

- **Passthrough del Event DOM en web**: mantiene la divergencia — la
  app seguiría leyendo `e.target` que no existe en Android.
- **Dos niveles (envelope + raw)**: el handler recibiría formas
  distintas según la plataforma — reproduce el problema que se corrige.
- **`origin` con más valores (`"system"`)**: el vocabulario actual no
  tiene productor de ese origen — añadirlo sin uso es contrato
  especulativo. Bump de `EVENT_CONTRACT_VERSION` si aparece.

## Consecuencias

- Un handler de app es **portable**: `e.data.text` vale en web y en
  Android — los helpers `textOf`/`boolOf` de los ejemplos se
  eliminaron.
- El `Event` DOM deja de ser API pública: la app no puede depender de
  `e.target` — cualquier dato nuevo entra por `EventDataMap` + bump.
- `parseEnvelope` es la frontera fail-closed: un host que emita
  envelope malformado produce `null` y el handler recibe el payload
  crudo (visible en logs), nunca un sobre a medias.

## Referencias

- Auditoría §11, hallazgo V14.
- `src/events.ts` — contrato DOM-free + parsers.
- `src/backends/web/index.ts` — `pickEventData` + `makeEnvelope` en
  attach-event; hydrate usa el mismo camino.
- `src/backends/android/index.ts` — `parseEnvelope` en dispatchEvent.
- `targets/android/.../ElurRenderer.kt` — `callEventHandler` con
  envelope JSON; `attachEvent`/`detachEvent` completos; sentinela
  `elur-program` en setText.
- `tests/unit/test-events.test.ts` + `tests/parity/events.js` —
  contrato verificado en vitest y en ambos engines.
