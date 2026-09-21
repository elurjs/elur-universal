# ADR-0044 — Descriptor de runtime explícito: identidad de motor y capacidades declaradas por el host

## Estado

Aceptado — 2026-09-20.

## Contexto

`EmbeddedHost.versions()` (R7.3) publicaba `engine` mediante una
heurística: la presencia de `globalThis.HermesInternal`. La auditoría
(§11, V15) la marcó como incorrecta y no portable:

- **Falso positivo por omisión**: cualquier engine sin `HermesInternal`
  informaba `"quickjs"` — Bun, JSC, V8 y QuickJS eran indistinguibles.
  El descriptor afirmaba algo que no sabía.
- **Sin capacidades**: no publicaba qué carriles expone el host object
  (`flushBinary`, `flushOps`, `requestFrame`), de modo que el runtime
  no podía declarar —ni verificar— el contrato real con el host.
- **Sin punto de verdad**: el composition root (`targets/android`)
  elige el motor vía intent extra, pero esa decisión nunca llegaba al
  runtime JS.

## Decisión

1. **`ElurBridge.engine: string`** — propiedad declarada por el host
   al registrar el bridge (`"quickjs-ng"` en `elurBridge.cpp`,
   `"hermes"` en `elurBridgeHermes.cpp`). La identidad viaja en el
   mismo objeto que ya define la superficie del contrato: ninguna
   parte la infiere del global.

2. **`createEmbeddedHost(handlers, opts?: { engine?: string })`** —
   el composition root puede declarar el motor cuando el bridge no lo
   expone (tests, bridge legacy). Prioridad: `opts.engine` →
   `bridge.engine` → `"unknown"`. `"unknown"` es una respuesta
   honesta, no un error: el descriptor deja de mentir.

3. **`RuntimeDescriptor`** — `versions()` ahora devuelve
   `{ ir, dlAbi, nav, engine, caps }` donde `caps` se lee del bridge
   real por presencia de método (`typeof b.flushBinary === "function"`).
   Las capacidades son *declaradas por el host*, no asumidas por el
   runtime: un host sin `flushOps` solo tiene el carril JSON.

4. **Log de boot ampliado** — la línea `[elur] runtime:` publica
   además las caps efectivas (`caps=flushJson,flushBinary,…`), para
   diagnóstico de mismatch en logcat antes de que el decoder falle.

## Alternativas descartadas

- **Mantener la heurística como fallback**: si el global miente en un
  sentido (ausente ⇒ no-Hermes), también puede mentir en el otro
  (un polyfill de `HermesInternal` ⇒ falso Hermes). Sin punto de
  verdad, el descriptor sigue siendo ficción.
- **Inyectar `__elurEngine` como global aparte**: duplica la
  superficie del contrato; `ElurBridge` ya es el objeto que el host
  construye — la identidad pertenece ahí.
- **Capabilities declarativas en un string**: `"v8;binary;frame"` es
  opaco y no verificable; la presencia de método ES la declaración
  real — si el host expone `flushBinary`, la cap existe.

## Consecuencias

- El runtime deja de afirmar un motor que no conoce. Tests y hosts
  sin bridge informan `"unknown"` — el log de boot lo hace visible.
- El contrato JS↔nativo gana una propiedad (`ElurBridge.engine`) —
  añadida al inventario del test de superficie declarada.
- Los fast-paths futuros (worklets nativos, encode nativo, GC
  controls) se declaran por el mismo mecanismo: propiedad/método en
  el bridge, leída por `caps` — nunca por sniffing de globals.
- La base queda lista para el `RuntimeSession` formal (R6.4): el
  descriptor es el primer campo del contrato de sesión.

## Referencias

- Auditoría §11, hallazgo V15.
- `src/backends/android/index.ts` — `NativeBridge.engine`,
  `RuntimeDescriptor`, `HostCapabilities`, `versions()`.
- `targets/android/app/src/main/cpp/elurBridge.cpp` /
  `elurBridgeHermes.cpp` — declaración `"quickjs-ng"` / `"hermes"`.
- `tests/unit/test-embedded-host.test.ts` — V15 (unknown, opts,
  bridge-declared) + inventario de superficie.
