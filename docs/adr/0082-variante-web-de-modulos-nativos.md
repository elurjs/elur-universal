# ADR-0082 — Variante web de módulos nativos (`fallback.web`)

Estado: aceptado — implementa la decisión D-F de
`docs/propuestas/modulos-nativos.md` §15. **Sin bump de ABI**: nada del
wire host↔JS cambia; es un canal local JS↔JS sobre el mismo
`CommandBridge`. El def gana el campo opcional `fallback` (autoría) y
`elur.plugin.json` lo espeja — cambio aditivo de manifest ya previsto
en §14.1 (el campo existía en el tipo pero sin fuente de verdad ni
resolución).

## Contexto

`PluginManifest.fallback.web` llevaba declarado desde ADR-0077 sin que
nada lo resolviera: `mountWebApp` trataba **todo** módulo declarado como
`unavailable` — required abortaba siempre, optional siempre sentinel.
Un plugin que publicara una variante web real no tenía carril para que
la negociación la entregara. Era la única divergencia abierta de §21.

## Decisión

### El def declara la variante; el paquete la auto-registra

```ts
defineNativeModule({
    name: "i18n",
    platforms: ["android", "web"],      // "web" exige fallback.web
    fallback: { web: "./src/web.ts" },  // entry del paquete
    commands: { info: { input: {}, output: {…} } },
});
```

`src/web.ts` (D-F: ruta explícita, nunca inferencia `.web.ts`):

```ts
import { registerWebModule } from "@elurjs/universal/native";
registerWebModule({
    name: "i18n",
    onCommand(callId, command, argsJson, reply) { … },
});
```

`fallback.web` nombra **el fichero**; la resolución es el import
normal del bundler (`import "@elurjs/i18n/web"` en el entry web de la
app o en su composition root) — simétrico a
`registry.register(ElurI18nModule(ctx))` en `MainActivity`: la app
declara defs, el composition root registra impls.

### `WebModule` = espejo JS de `ElurModule`

(`src/native/webModule.ts`, DOM-free) Misma superficie que el binding
Kotlin (`ModuleRegistry.kt`): `onCommand(callId, command, argsJson,
reply)` con `reply.ok(dataJson)`/`reply.err(code, msg)`, `onCancel`,
`onSessionEnd`, `attach(emit)` (ElurEventSource) y
`onEventSubscription(event, active)` para el gate de suscripciones.

El wire JS↔impl **replica el del host** — `argsJson`/`dataJson` son
strings JSON. Un impl que pasara objetos vivos divergiría del binding
nativo (la app no notaría la diferencia en web y rompería en nativo).

### `mountWebApp` negocia sobre un `ModuleRuntime` local

`createWebModuleRuntime()` construye `createModuleRuntime` sobre un
`CommandBridge` in-process que:

- `handshake` → responde `hello` sintetizado
  `{sessionId, platform:"web", primitives:[…], modules:impls registradas}`;
- `subscribe`/`unsubscribe` → `impl.onEventSubscription(event, active)`
  (mismo gate que el host — §11.2.4);
- `release-all` → `onSessionEnd` de todas las impls;
- comandos de módulo → `impl.onCommand` con reply que resuelve
  `dispatchResult` (JSON inválido → `internal`, impl que lanza →
  `internal`, módulo no registrado → `module_not_found`);
- eventos → `emit` adjunta al primer uso y despacha con `sessionId`
  de la sesión (el filtro de época del runtime aplica igual).

Con eso `mountWebApp` llama a `negotiate()` real: **impl registrada +
"web" en `platforms`** → `ModuleHandle` vivo; ausente → sentinel
`unavailable`; required ausente → `module_not_found` aborta el mount.
El `dispose()` del mount hace `reset()` — release-all cortesía cierra
handles de las impls.

### Anti-deriva

- `defineNativeModule` valida: `fallback.web` debe ser ruta no vacía,
  y exige "web" en `platforms` cuando `platforms` está presente
  (declarar la variante sin la plataforma la haría inalcanzable).
- `defToPluginManifest` espeja `def.fallback` — el `opts.fallback` del
  CLI queda obsoleto (`--web` avisa; la fuente es el def).
- `verifyPluginManifest` compara `fallback.web` manifest↔def — la
  deriva del campo ya no es invisible (antes se copiaba ciegamente).
- `plugin sync` exige el fichero `fallback.web` en el paquete cuando
  `platforms` contiene "web" (la carpeta `web/` no aplica — la
  variante es un `.ts` publicado, no un binding nativo).

## Alternativas descartadas

- **`fallback.web` como factory exportada en el def**: el def debe ser
  JSON-serializable (§6.1) — no puede portar código. La ruta + registry
  separa declaración (dato) de implementación (import).
- **Bundler resolviendo el campo a imports automáticos**: plugin de
  build que lee manifests e inyecta imports — "resuelto por build" en
  su lectura más literal, pero añade un plugin de bundler frágil por
  ahorrar un `import "@elurjs/x/web"` explícito en el composition
  root. Explícito gana (principio 1 del spec).
- **Variante web como objeto inline en `services.modules`**: pasar la
  impl junto al def en el mount rompe la separación app↔plugin — el
  autor de la app no debería conocer la clase concreta.
- **SSR placeholder por impl**: el placeholder de platformView
  (`fallbackWeb` por vista, §13) sigue siendo renderer-side y
  declarativo; este ADR cubre el módulo entero (comandos/eventos/
  handles), no solo la vista.

## Consecuencias

- `@elurjs/i18n` ejerce el carril completo: `src/web.ts`
  auto-registrable (navigator.languages + tzOffset), `platforms`
  gana "web", manifest regenerado con `fallback.web`.
- `mountWebApp` deja de falsificar `unavailable` — un módulo con
  variante registrada entrega handle real y `invoke` funciona.
- Un `fallback.web` declarado cuya impl no se importa → módulo
  ausente (sentinel/missing igual que host sin registrar) — el campo
  declara *dónde vive* la variante, no la instala.
- Tests: `tests/unit/test-web-module.test.ts` (14 casos: negotiate,
  invoke, eventos, hostObjects, reset, mountWebApp e2e) +
  `tests/parity/web-module.js` (16 asserts QJS+Hermes — el runtime es
  DOM-free).
