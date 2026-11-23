# ADR-0080 — Platform Views como primitiva de contrato

Estado: aceptado — implementa la capa 5 del contrato de módulos
(`docs/propuestas/modulos-nativos.md` §13). **Sin bump de ABI**: el wire
ya tiene las ops (`create-platform-view`/14, `update-platform-view-props`/
15, `set-platform-view-visible`/16 — DL ABI v8) y `platformViews` ya era
campo del def; esta capa es contrato por encima, no transporte nuevo.

## Contexto

La primitiva existía ad-hoc: `ElurRenderer.PlatformViews.register()`
global sin dueño, props aplicados por el dispatch genérico, eventos de
la vista sin camino (attach-event caía fuera del `when` — silencio), y
nada validaba que `module`/`view`/props declarados en un nodo IR
correspondieran a un `platformViews` del def negociado.

## Decisión

### JS — `platformView(entry, view, init)` (`src/native/platformView.ts`)

Factoría DOM-free que produce un fragmento `UIResult` mergeable en
`ui` (el reconciler emite las mismas ops que para `<platform-view>`
literal — el nodo resultante es idéntico; la factoría solo añade
**validación y cableado de eventos por contrato**):

- **entry = `ModuleHandle`** (negociado): `def.platformViews[view]` debe
  existir → si no, `unknown_command`. Props validadas contra
  `decl.props` (key fuera del spec → throw); eventos contra
  `decl.events` y la clase `discrete`/`continuous` la fija el spec en el
  `EventBinding` — la app no la elige.
- **entry = sentinel `unavailable`** (§8.3.3): el nodo sale igual con
  `module`/`view` — sin def no hay qué validar; el host rinde
  placeholder (§15: un placeholder no acredita la función nativa). El
  sentinel ganó campo `name` para esto.
- Los handlers comparten el registro global `h<N>` vía el nuevo
  `registerUiHandler` exportado de `ir/ui.ts` — sin colisión al mergear
  fragmentos.
- `ModuleHandle.def` expone el def validado — es lo que hace la
  validación posible sin re-declarar nada.

### Host Android — módulo dueño de sus vistas

- `ElurPlatformViewSource` (en `ModuleRegistry.kt`): el módulo declara
  `platformViews: Map<view, (Context, PlatformViewEmit) -> View>` —
  la factory es del módulo, no de un registry global suelto. El
  registry resuelve `platformViewFactory(module, view)`; una vista que
  el módulo no declara no se crea por este carril.
- `ElurRenderer.createPlatformView` consulta **primero** el registry de
  módulos y cae al `PlatformViews` ad-hoc como escape hatch (mantiene
  `web:webview` del demo). Vista inexistente en ambos → `Log.e` +
  sin nodo, igual que antes.
- **Eventos por nodo**: la factory recibe `emit(event, dataJson)` —
  `attach-event` sobre un nodo PV registra `handler + class` en
  `pvHandlers["$id:$event"]` (el `else` del `when` de attachEvent;
  antes se descartaba en silencio), `detach-event` lo retira y
  `deleteNode` purga el nodo completo. El emit enruta por
  `callEventHandler` con la clase declarada — el evento es del
  **nodo-instancia**, no broadcast del módulo (por eso es attach-event
  y no el envelope `__elur_module_event`: §11 sigue siendo para
  eventos de módulo, §13 para eventos de instancia).
- `unregister` cierra la sesión del módulo (`onSessionEnd`) — sus
  handles y factories mueren con él.

## Alternativas descartadas

- **Eventos PV por el envelope `__elur_module_event` con handleId**:
  exigiría crear un hostObject por vista solo para enrutar eventos;
  `attach-event` ya porta handler + clase + payload por nodo — es el
  canal correcto para eventos de instancia. (§13 dice "mismo envelope
  y clase" — la clase sí viaja; el envelope de instancia es el propio
  attach-event.)
- **Registry global `PlatformViews` como único carril**: rompe la
  propiedad — cualquiera registraría vistas de un módulo ajeno sin que
  el handshake lo vea; se queda como escape hatch documentado.
- **Bump de ABI**: innecesario — ningún mensaje cambia; la novedad es
  quién declara y quién valida.
- **`using`/GC para vistas**: igual que handles (§7.4.2) — el lifetime
  es el del nodo IR (create/delete), ya resuelto por el reconciler.

## Consecuencias

- El ejemplo `platformview` ad-hoc sigue funcionando vía escape hatch;
  los plugins reales declaran `platformViews` en el def — `plugin sync`
  los lista en `exports.platformViews` y la vista es verificable por
  handshake (módulo ausente → vista inexistente, sin magia).
- Web: `registerPlatformView(module, view, {create, apply})` existente
  + placeholder `data-elur-type` cuando falta — comportamiento
  compatible; la variante `fallback.web` del manifest (D-F) sigue
  pendiente de build (§15).
- Con esto el contrato de módulos queda **completo en superficie**:
  commands, host objects por handle, platform views por contrato,
  eventos clasificados, negociación y manifest anti-deriva. Queda la
  capa 4 (codegen) como tooling, no como primitiva.
