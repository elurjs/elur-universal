# ADR-0079 — Host Objects por handles ligados al epoch de sesión

Estado: aceptado — implementa la capa 3 del contrato de módulos
(`docs/propuestas/modulos-nativos.md` §7, decisión D-C). Bump de ABI
`NATIVE_ABI_VERSION` 3 → 4: la convención de wire `<obj>/create`,
`<obj>/<método>` y `release` con `handleId` es contrato nuevo que un
host v3 no conoce, y `ElurModule` gana `onSessionEnd()`.

## Contexto

La primitiva 2 del contrato (Host Objects: objetos nativos vivos sin
serialización por llamada) existía solo en el tipo `hostObjects` del
def — sin wire ni lifetime. La spec §7.2 fijó handles por ID sobre el
canal Commands existente; este ADR aterriza la convención exacta, el
ciclo de vida ligado al epoch (§7.4.3/§7.4.4) y la pieza host-side que
hace el bookkeeping genérico.

## Decisión

### Wire — commands ordinarios, convención de nombre

```text
creación     <obj>/create          args ctor → reply {"handleId":"h-N", …props}
método       <obj>/<método>        args {"handleId":…, …args}
liberación   release               args {"handleId":…}
cortesía     ctl "release-all"     args {"sessionId":N}
```

- `handleId` es **opaco** (`"h-N"` por tabla), primer campo del args en
  cada método (§7.4.4 — el host resuelve id→objeto antes de despachar).
- `/` es separador reservado: `defineNativeModule` rechaza nombres de
  hostObject o de método que lo contengan — fail-loud en autoría, no en
  runtime.
- La reply del create repite las `props` declaradas en
  `hostObjects.<obj>.props` como estado inicial (§7.4.1); un create sin
  `handleId` en la reply es `internal` (host fuera de spec).

### JS — `HostObjectHandle` (module.ts)

`ModuleHandle.createObject(object, args?)` emite `<obj>/create` y
envuelve la reply en un handle con `invoke(method)`, `release()` y
`on(event)`. Reglas:

- Método no declarado en `hostObjects.<obj>.methods` →
  `unknown_command` sin tocar el bridge; evento no declarado igual.
- `release()` es el dispose normativo (§7.4.2) e **idempotente**: dos
  liberaciones, o una tras la muerte del epoch, resuelven sin viajar.
- Un handle liberado localmente rechaza sus métodos con `unavailable`
  (`handle_invalid`) sin emitir por el bridge — vivo = seguir en la
  lista `liveObjects` del runtime.
- Eventos del objeto viajan por el canal de eventos del módulo con
  `handleId` en `data`; `handle.on()` suscribe `module:event` y filtra
  por id (los marcadores CESM llegan resueltos — la región declarada ya
  acota el dueño, §7.4.1/§16).
- `reset()` invalida todos los handles y emite `release-all` como
  cortesía — la **garantía** de liberación es el purge por epoch del
  host (§7.4.3), no el comando.

### Host — bookkeeping por epoch (ModuleRegistry.kt)

- `ElurModule.onSessionEnd()` (default no-op): el registry lo invoca en
  cada `handshake` (antes de responder el hello — los handles viejos no
  sobreviven al epoch) y ante el ctl `release-all`. Bookkeeping host,
  nunca despachado a usuario.
- `HandleTable`: tabla `handleId→objeto` reutilizable por módulo —
  `create` emite el id opaco, `get` resuelve (null = `unavailable` +
  `handle_invalid`), `release` idempotente, `releaseAll` desde
  `onSessionEnd`. El módulo despacha `create`/métodos/`release` contra
  su tabla — el patrón canónico lo muestra `SessionModule` en
  `ModuleRegistryTest`.
- `clear()` del registry también cierra sesiones (teardown completo).

## Alternativas descartadas

- **Tabla de handles en el registry** (el registry posee id→objeto y
  enruta métodos): duplicaría el bookkeeping — el objeto nativo es del
  módulo, que ya debe guardarlo; registry-owned añade un segundo mapa
  sin quitar el primero. `HandleTable` da la tabla genérica sin
  centralizarla.
- **`release-all` por módulo con lista de ids**: exige tracking JS de
  cada id y N mensajes; el comando único + `onSessionEnd` es O(1) y
  cubre handles que el JS olvidó liberar.
- **GC-driven release** (`FinalizationRegistry`): no portable (§7.4.2)
  — sigue fuera del contrato; `release()` explícito es normativo.

## Consecuencias

- ABI v4: defs compilados contra v3 rechazan con el mensaje de mismatch
  ya existente (`defineNativeModule`), y `plugin sync` regenera el
  manifest — dogfoodeado con `@elurjs/i18n` (re-emitido a abiVersion 4).
- Ningún glue por motor: todo viaja por `callCommand`/`dispatchResult`
  (principio 5; el estándar de §3 intacto).
- Los módulos sin estado (`i18n`, `state`) no pagan nada: `onSessionEnd`
  default y cero tablas.
- Prerrequisito de capa 5: un `platform-view` será un host object con
  handle en el árbol IR — mismo lifetime.
