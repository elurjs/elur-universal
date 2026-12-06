# ADR-0242 — Producción Real: Sesiones Multi-Usuario, `@elurjs/secure-storage`, OAuth PKCE, Mutaciones A2UI, Multipart/Files y Capa de Datos

- **Estado**: Aceptado e implementado (`0.5.0`)
- **Fecha**: 2026-12-06
- **Relacionado**: ADR-0184, ADR-0207, ADR-0232, ADR-0235, ADR-0241

## Contexto

Con el núcleo multiplataforma (Taffy + CSS Grid, Web/Android/Linux/Windows) y el protocolo SDUI/A2UI v2 certificados, faltaban tres pilares concretos para construir aplicaciones comerciales completas de punta a punta:

1. **Auth de usuario final y aislamiento por sesión en el Gateway**: la autenticación existente protegía el Control Plane (agentes/publicadores), pero el Data Plane (`/poll`, `/stream`, `/action`, `/serve`) trataba `surfaceId` como espacio global. Además faltaban almacenamiento seguro respaldado por el SO y un flujo estándar OAuth 2.0 + PKCE.
2. **Ciclo completo de mutaciones en A2UI y subida de archivos**: los botones A2UI carecían de un ciclo declarativo `idle → pending → success | error` con parches optimistas y rollback automático, y `http` no soportaba cuerpos `multipart/form-data` binarios ni selector nativo de archivos/imágenes.
3. **Ergonomía para apps híbridas y listas nativas**: comando `dev` unificado para workspaces `server + app`, capa reactiva cliente `useQuery`/`useMutation`, gestos `swipeActions` + caché de imágenes en disco + `placeholderColor` en Android, y un ejemplo oficial CRUD completo con SQLite.

## Decisión

### 1. Auth de usuario + Sesiones aisladas en el Gateway (TS/JS, Go y Python)
- **`@elurjs/sdui-server`** (`packages/sdui-server/src/gateway.ts`, `auth.ts`), **`server-sdks/go`** (`gateway.go`) y **`server-sdks/python`** (`gateway.py`) añaden:
  - `SduiUserPrincipal` (`userId`, `tenantId`, `roles`, `claims`) y `SduiSessionScope` con clave canónica `u:<tenant>:<user>:<id>` (`formatScopeKey`).
  - `authenticateUser` + `requireUserAuth` sobre el Data Plane (`/poll`, `/stream`, `/action`, `/serve`), aislando streams SSE y snapshots por usuario e inyectando `user` verificado en `ActionHandlerContext`.
  - `createJwtUserAuthenticator` / `signUserJwt` / `verifyUserJwt` (HS256 + EdDSA sobre WebCrypto, cero dependencias externas).
- **Paquete opcional cliente `@elurjs/secure-storage`** (`packages/secure-storage/`):
  - Android Keystore AES-256-GCM (`ElurSecureStorageModule.kt`), Windows Credential Manager DPAPI (`elur_secure_storage_module_win.cpp`), Linux Secret Service (`elur_secure_storage_module.cpp`) y WebCrypto AES-256-GCM no extractable en memoria (`src/web.ts`). Fail-closed (`null` si no disponible).
- **OAuth 2.0 + PKCE (`src/auth/oauth.ts`)**:
  - `generatePkcePair` (RFC 7636 S256), `buildAuthorizationUrl`, `parseAuthCallback`, `exchangeAuthorizationCode`, `refreshAccessToken`, `openAuthSession` (Chrome Custom Tabs en `ElurAuthSessionModule.kt` + deep link) y `runOAuthPkceFlow`.

### 2. Ciclo declarativo de mutaciones A2UI + Multipart HTTP + Selector de archivos
- **Mutaciones A2UI (`src/sdui/a2ui.ts`, `src/sdui/a2uiSurface.ts`)**:
  - `action.mutation` (`{ id, statusPath, optimistic?, timeoutMs?, disableWhilePending? }`) gestiona automáticamente `idle → pending → success | error`, deshabilita el botón mientras `pending === true`, aplica parches optimistas en un `batch()` y ejecuta **rollback automático** exacto si el handler rechaza o vence `timeoutMs`.
- **Multipart HTTP (`src/native/http.ts`, `ElurHttpModule.kt`)**:
  - `ElurBlob`, `ElurFile`, `ElurFormData` y `encodeMultipartFormData` (RFC 7578) con transporte binario seguro vía `bodyBase64` en hosts nativos y `Uint8Array` en Web.
- **Selector nativo de archivos/imágenes (`src/native/files.ts`, `ElurFilesModule.kt`)**:
  - `pickFiles` / `pickImage` / `pickedFileToElurFile` sobre Android SAF (`ACTION_OPEN_DOCUMENT`) y fallback `<input type="file">` en Web.

### 3. Ergonomía híbrida, listas/imágenes nativas y ejemplo CRUD
- **`elur dev-workspace` (`cli/dev-workspace.mjs`)**: levanta `dev:server` y `dev:app` juntos con logs prefijados y reinicio automático del servidor en workspaces `universal-ai` / `hybrid`.
- **Capa reactiva cliente (`src/data/index.ts`)**: `createQueryClient`, `provideQueryClient`, `getQueryClient`, `useQuery` (caché, `staleTimeMs`, deduplicación in-flight, retry exponencial, invalidación por prefijo) y `useMutation` (`onMutate` optimista + rollback en `onError` + `invalidateKeys`).
- **Android nativo (`ElurListView.kt`, `ElurImageService.kt`, `ElurRenderer.kt`, `src/backends/web/index.ts`)**:
  - `ItemTouchHelper` con `swipeActions` (`left`/`right`) en `ElurListView`, caché LRU en disco (50 MiB, SHA-256 por `src#bucket`) en `ElurImageService` y `placeholderColor` inmediato en Android y Web.
- **Ejemplo oficial `examples/crud-ai/`**: login JWT + sesiones aisladas + CRUD SQLite + mutaciones A2UI + subida multipart + `useQuery`/`useMutation`.

## Actualización `v0.5.1` — Permisos declarativos en core y extracción de `@elurjs/permissions` + `@elurjs/files`

1. **Permisos declarativos y ciclo de vida en el core (`@elurjs/universal/sdui`)**: `src/sdui/permissions.ts`, `doc.onMount` / `doc.onFocus`, `createSurface.onMount` / `createSurface.onFocus` (`notifyFocus()`), `action.requiresPermission`, `action.permission`, push en vivo `requestPermission` y concesión fail-closed `grants.permissions`. Sin evaluador instalado el core falla cerrado (`"unavailable"`).
2. **Paquete opcional `@elurjs/permissions`**: provee la capa programática (`checkPermission`, `requestPermission`, `checkPermissions`, `requestPermissions`, `openAppSettings`) + bindings en Android (`ElurPermissionGate`), Web, Linux y Windows, y se auto-registra en `registerPermissionEvaluator(...)`.
3. **Extracción del paquete opcional `@elurjs/files`**: `pickFiles` / `pickImage` / `pickedFileToElurFile` pasan de `src/native/files.ts` a `packages/files/` (con `ElurActivityResultGate` genérico en Android para desacoplar `MainActivity.kt`), dejando únicamente `ElurFormData` / `ElurFile` / `ElurBlob` en el core.
