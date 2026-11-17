# ADR-0219 — `{ref:"event"}` resuelve al EventEnvelope y oráculo consciente del eje de scroll

Fecha: 2026-11-16 · Estado: aceptado

## Contexto

La primera verificación end-to-end del flujo agente→gateway→dispositivo
(demo DevFest, `examples/devfest`) la ejecutó un sub-agente LLM que
publicó documentos SDUI firmados y mensajes A2UI contra `elur sdui
gateway` con un emulador Android, una ventana GTK4 y Web consumiendo en
vivo. El ejercicio destapó dos defectos que los tests no veían:

1. **`bindValue` A2UI escribía `null` en la signal ligada.** El adapter
   (`src/sdui/a2ui.ts`) generaba `{get:[{ref:"event"},"text"]}` para el
   intent `set` del binding bidireccional. En producción el handler
   recibe el `EventEnvelope` completo `{v,event,origin,ts,data}`
   (ADR-0047, `src/events.ts`) — `event.text` no existe → `get` →
   `null` → la signal se corrompía en cada `input`/`change`. Los tests
   unitarios pasaban porque despachaban el payload suelto en vez del
   envelope: codificaban la forma equivocada.
2. **Falsos positivos de `sdui.layout.overflow`.** `layoutRules`
   (oráculo Yoga C++, ADR-0188) marcaba como `error` cualquier rect que
   excediera el viewport fijo de inspección (390×844). El contenido
   scrollable excede el viewport *por diseño* — el agente no podía
   producir un `inspect` limpio para una agenda con `scroll-view`.

## Decisión

1. **`{ref:"event"}` es el EventEnvelope — el payload va bajo `data`.**
   Los tres sitios del adapter que leían campos de evento
   (`bindValue` → `text`/`progress`; CheckBox → `checked`; query del
   ChoicePicker filterable → `text`) emiten ahora
   `{get:[{get:[{ref:"event"},"data"]}, <campo>]}`. La alternativa —
   desenvolver `e.data` en `lower.ts` antes de `runIntents` — se
   descartó: perdería `origin`, y el contrato expone `origin`
   precisamente para que los intents distingan gesto real de mutación
   programática (la escucha programática de `input` que dispara un
   patch O(1) es el caso que motivó el hallazgo). Con la ruta
   corregida el write-back programático re-escribe el mismo valor —
   idempotente, no hace falta guarda adicional. La semántica queda
   documentada en el doc-contrato de `runIntents` y los tres tests que
   codificaban la forma suelta ahora despachan el envelope real
   (`v:5, event, origin:"user", ts, data`).
2. **`layoutRules` suprime el overflow del borde lejano en el eje de
   scroll del ancestro.** `irToOracleInput` marca `scroll-view`/`list`
   con `scroll:"x"|"y"` según `props.horizontal` resuelto. Un nodo bajo
   un scroller vertical puede exceder el borde inferior (contenido
   recortado, alcanzable con scroll); un nodo bajo un scroller
   horizontal puede exceder el borde derecho. Los bordes negativos
   (`x<-0.5`, `y<-0.5`) y el eje no-scroll siguen siendo `error` —
   contenido antes del origen o recorte en el eje fijo sí indican bug.

## Consecuencias

- `sdui inspect` vuelve a ser usable como gate para contenido
  scrollable: la agenda del demo (scroll-view + 6 tarjetas) inspecciona
  con solo `INFO sdui.oracle.unmeasured` y ningún error.
- Los bindings bidireccionales A2UI (`TextField`, `Slider`, `CheckBox`,
  query del ChoicePicker) escriben el valor real del evento en Web,
  Android y Linux — igual en los tres hosts porque es el mismo
  EventEnvelope del contrato.
- Documentos publicados antes del fix con intents leyendo `event.data`
  explícito (la agenda del agente ya usaba
  `{get:[{get:[{ref:"event"},"data"]},"checked"]}` como workaround)
  siguen siendo válidos — la semántica declarada ahora coincide con lo
  que siempre ejecutó el host.
- Quedan como pendientes cosméticos declarados: chips del ChoicePicker
  rompen la etiqueta a mitad de palabra y la label del CheckBox se
  trunca en Android (dimensionado fijo del catálogo básico A2UI).

## Verificación

- `tests/unit/test-sdui-a2ui.test.ts`, `test-sdui-intents.test.ts`,
  `test-sdui-lower.test.ts`: despachan `EventEnvelope` real — el
  binding escribe `event.data.*`.
- `tests/unit/test-sdui-oracle.test.ts`: +3 casos (supresión por eje,
  borde negativo sigue siendo error, `irToOracleInput` marca el eje).
- `tests/parity/sdui-a2ui.js`: handler `input` invocado con el
  envelope → `set` escribe la signal — misma aserción bajo QuickJS y
  Hermes (116/116).
- Evidencia en vivo: `examples/devfest`, rev 3–7 publicados por el
  agente, `Ed25519 OK` y remontaje O(1) en emulador Android.
