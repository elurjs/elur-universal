# ADR-0093 — `permission.request` como comando estándar del ABI

Estado: aceptado — 2026-09-30

## Contexto

El spec §10.2 defiere el comando genérico de petición de permiso: todo
plugin que declara `permissions` debe responder `permission.request
{id} → {granted}` por el canal normal de comandos. Antes de ABI v5 no
existía — cada módulo con permisos resolvía el flujo por su cuenta
(`@elurjs/location` consultaba `ElurPermissionGate` ad-hoc al entrar al
command), y JS no podía pedir un permiso sin disparar la operación que
lo consume.

## Decisión

`permission.request` (`PERMISSION_REQUEST` en `manifest.ts`) entra al
ABI v5 como comando estándar, con semántica fija en las tres capas:

- **Runtime JS** (`module.ts`): lo reconoce aunque no esté en
  `commands`; valida que el `id` pedido esté declarado en
  `def.permissions` — un id ajeno rechaza localmente `unknown_command`
  sin tocar el bridge. `ModuleHandle.requestPermission(id)` es la
  facade tipada que desenvuelve `{granted} → boolean`.
- **Host Android** (`ModuleRegistry`): lo intercepta antes del
  dispatch — nunca cae al `onCommand` del módulo. Resuelve `id` contra
  `ElurModule.permissions` (mapa `id → permiso de plataforma`),
  ejecuta el flujo vía `permissionRequester` (ElurPermissionGate +
  Activity; `ElurRenderer` lo inyecta) y responde `{granted}`. Host sin
  flujo → `unavailable`.
- **Web** (`webModule.ts`): el bridge delega en `impl.requestPermission`
  — mismo wire, respuesta idéntica; el impl decide (p.ej. Permissions
  API o conceder siempre en dev).
- **Codegen**: el esqueleto Kotlin emite el mapa `permissions`, el mock
  responde los ids declarados y la facade TS expone
  `requestPermission(id)`.

El flujo ad-hoc de location se conserva (el gate sigue revisando antes
de tocar `LocationManager`); el comando estándar lo complementa — la
app puede pedir por adelantado sin arrancar `getCurrent`.

## Consecuencias

- Bump `NATIVE_ABI_VERSION` 4→5 (parte 2; viaja con ADR-0092).
- `ElurRenderer` gana `timeoutScheduler` (main handler) y
  `permissionRequester`; cuando el container context no es `Activity`
  el requester devuelve `false` → `unavailable` fail-loud.
- `permission.request` queda reservado: un módulo que lo declare en
  `commands` colisiona con el estándar — validación lo rechaza.
- Descartado: canal aparte del bridge (otro `__elur_*` global) — el
  contrato ya tiene commands con reply; un segundo carril duplicaba
  callIds, timeouts y tests para nada.
