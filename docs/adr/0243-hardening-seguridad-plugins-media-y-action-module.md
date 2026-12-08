# ADR-0243 — Plugins Multimedia (`@elurjs/camera`, `@elurjs/microphone`), Permisos en `elur.app.json`, `action.module` y Hardening Integral (`0.5.4`–`0.5.10`)

- **Estado**: Aceptado e implementado (`0.5.10`)
- **Fecha**: 2026-12-07
- **Relacionado**: ADR-0102, ADR-0185, ADR-0227, ADR-0228, ADR-0229, ADR-0242

## Contexto

Entre `v0.5.4` y `v0.5.9` se incorporaron tres capacidades clave sobre la plataforma modular:
1. Declaración de permisos Android en `elur.app.json` (`permissions: [...]`) fusionados automáticamente en `AndroidManifest.xml` por `gen-host-integration`.
2. Paquetes opcionales multimedia `@elurjs/camera` y `@elurjs/microphone` (Android, Web, Linux V4L2/PipeWire/ALSA, Windows) más captura de cámara en `@elurjs/files` y barrels automáticos `index.web.ts`.
3. Invocación declarativa de módulos nativos desde A2UI (`action.module`) en `a2ui.ts` y `a2uiSurface.ts`.

Una auditoría posterior (`docs/AUDITORIA-2026-12-07-CHECKLIST.md`) detectó brechas de seguridad y robustez que debían cerrarse antes de consolidar la línea `0.5.x`: bypass de `SignerGrants` en `action.module` y push `requestPermission`, IDOR en `/poll`/`/serve` mediante claves `u:` sin validar en los 3 SDKs, bypass de PoP y Root Keys vacías en Python/Go, pérdida de `permissions` en `intersectGrants()`, data race en `handleAction` de Go, debilidades en RFC 9421, lectura no acotada de streams HTTP/archivos, `repeat(65535)` en Taffy, y bugs específicos en bindings Android/Linux/Windows/Web.

## Decisión

### 1. Modelo fail-closed para `action.module` y `requestPermission` push
- `validateIntent` (`src/sdui/envelope.ts`) y `mountA2uiSurface` (`src/sdui/a2uiSurface.ts`) validan toda invocación `a2ui.module` contra `manifest.modules`, `grants.modules` y (para `http.request`) `grants.hosts`.
- Los módulos sensibles (`secure_storage`, `auth_session`, `crypto`, `kv`, `http`) quedan **bloqueados por defecto** en `action.module` salvo concesión explícita en `grants.modules` o `manifest.modules`.
- `handlePermissionPush` (`requestPermission`) respeta `opts.validate?.grants?.permissions` antes de abrir diálogos del SO.
- `intersectGrants()` (`src/sdui/trust.ts`) interseca explícitamente `permissions`, `resolveAnchorKey` impide bypass de root keys revocadas sin `kid`, y `verifyTrustChain` exige invariancia monotónica de `tenant` entre eslabones de delegación.

### 2. Hardening multi-SDK (`@elurjs/sdui-server`, `server-sdks/go`, `server-sdks/python`)
- **Anti-IDOR**: `surfaceId` y `doc` validan estrictamente contra `^[A-Za-z0-9_-]+$` (bloqueando inyección de claves `u:<tenant>:<user>:<id>`) y `formatScopeKey` sanea `:`.
- **PoP y Root Keys fail-closed**: `POST /session` exige autenticación de usuario cuando está activa y rechaza sobrescritura de `sessionId` existente con HTTP `409`; Python y Go rechazan sesiones no registradas en `require_action_pop` y rechazan `/admin/keyset` / `/admin/epoch-reset` cuando `rootPublicKey` está vacío.
- **RFC 9421**: parámetro `created` obligatorio en TS, Go y Python y cobertura de query string en `/actions` (`pathname + search`).
- **Concurrencia y persistencia**: corregido data race en `handleAction` de Go + mutex/temp atómico en `FileStore`; `scopedLiveItems` persistidos en `SduiServerStore` (Memory/SQLite/PG/Redis) y evicción FIFO acotada de nonces/hashes; `verifyExpected` consulta `store.getKeyset()` activo; `POST /publish` no permite sobrescribir `config.manifest`; `/rpc/agent` exige auth de usuario/PoP; lectura streaming acotada en `readBodyText` y `toNodeHandler`.
- **Paridad MCP**: herramientas unificadas (14 tools) entre MCP stdio (`cli/sdui.mjs`) y MCP Streamable HTTP (`packages/sdui-server`).
- **Scaffolds y ejemplo CRUD**: `corsOrigins` ya no habilita `"*"` en `0.0.0.0`; `examples/crud-ai/server.ts` cierra el lookup en prototipo en `/api/login`, exige `authToken` en Control Plane y añade CORS en `OPTIONS` y límite de 10 MiB en `/api/upload`.

### 3. Plugins nativos, Taffy FFI y hosts
- `decodeBase64` puro JS en `@elurjs/camera` y `@elurjs/microphone` (compatible con QuickJS-ng y Hermes), más `parseAuthCallback(..., expectedRedirectUri)` y manejo seguro de errores no-JSON en `src/auth/oauth.ts`.
- **Android**: esquema estricto `https://` (o loopback) en `ElurAuthSessionModule`, `cancelPendingIfResumed()` en `MainActivity.onResume()`, `Content-Type` case-insensitive + stripping de `Authorization`/`Cookie` en redirects cross-origin + lectura acotada en `ElurHttpModule`, `onError` en `ElurActivityResultGate`, lectura acotada en `ElurFilesModule`/`ElurCameraModule`, limpieza y sincronización en `ElurMicrophoneModule`, `askedBefore` post-respuesta en `ElurPermissionsModule`, claves sin colisión + `KeyInfo` real en `ElurSecureStorageModule`, `allowBackup="false"`, y guard SSRF + headers + cota de evento en `ElurRealtimeModule`.
- **Linux/Windows/Web**: `poll()` + RAII `mmap` + `maxDimension` + archivos `0600` en cache dir en `camera`/`microphone` Linux; `pw-record` soportado en `record`; `--` y validación de atributos en `secret-tool`; cierre sin UAF en `realtime` Linux/Windows + bloqueo CRLF en WinHTTP; `OFN_NOCHANGEDIR` en `files` Windows; `hexEncode` anti-wildcard + cota 2560 B en `secure-storage` Windows; `base64` y `wpath` en `microphone` Windows; `NonPackaged` en `permissions` Windows; Base64 por chunks en Web.
- **Taffy Rust C-ABI**: cota `MAX_GRID_REPEAT_COUNT = 256` en `grid_parse.rs` y `catch_unwind` + `i32::try_from` en `lib.rs`.
- **Interoperabilidad ECIES/HPKE**: `packages/sdui-server/src/hpke.ts` documenta explícitamente su perfil ECIES propio interoperable Node ↔ C++ OpenSSL y `elur_crypto_module.cpp` verifica el retorno de `RAND_bytes`.
