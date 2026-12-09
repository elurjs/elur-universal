# Changelog

All notable changes to the `@elurjs/*` packages are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)
and versions follow [Semantic Versioning](https://semver.org/).

Since `0.2.0`, all platform packages (`@elurjs/android`, `@elurjs/linux`,
`@elurjs/linux-x64`, `@elurjs/windows`, `@elurjs/windows-x64`) — and since
`0.3.0`, `@elurjs/sdui-server` — are released in lockstep with
`@elurjs/universal` (ADR-0223, ADR-0232).

<!-- markdownlint-disable MD024 — Keep a Changelog repeats ### Added/Changed/Fixed per release -->

## [0.6.1] — 2026-12-08

### Fixed

- **`@elurjs/universal-ui` empaquetado npm listo para Node ESM puro, Bun y bundlers:** añadidos `build.mjs` + `tsconfig.build.json` (`prepack` compila `dist/{index,tokens,icons,components,a2ui}.mjs` + `.d.ts`), `publishConfig.access = "public"` y empaquetado automático en `.github/workflows/build-hosts.yml`.
- **Paridad de tags Go SDK:** tag `server-sdks/go/v0.6.1` alineado con `v0.6.1`.

## [0.6.0] — 2026-12-08

### Added

- **`ADR-0244` — Elur Forma: nuevo paquete `@elurjs/universal-ui`** (lockstep `0.6.0`, especificación en `docs/DISENO-UNIVERSAL-UI-Y-ORACULO-TAFFY.md`):
  - **Sistema de tokens** (`packages/universal-ui/src/tokens/`): paletas semánticas light/dark calibradas a WCAG AA con derivación de acentos de marca (`deriveAccentTokens`), escala tipográfica multiplataforma con `lineHeight` unitless (ADR-0140) y `tabularNums` por rol, ritmo espacial 4pt, radios/sombras/motion, presets `elur`/`adaptive` y ergonomía por plataforma (iOS/Android/Web/Linux/Windows — alturas táctiles, SafeArea por defecto, radios).
  - **86 iconos vectoriales 24×24** reducidos a comandos `path` del draw-list `canvas` (ADR-0020), con mapeo desde los nombres de iconos estándar A2UI.
  - **Builders de componentes** (base/data/feedback/navigation/responsive) sobre Taffy CSS Grid real: `repeat(auto-fit, minmax(...))` intrínseco, tracks `minmax(0, 1fr)`, navigation shell sidebar/content, breakpoints canónicos `compact 600 / medium 840 / expanded 1040` y centrado desktop `maxWidth: 1040`.
  - **Nivel A — adapter A2UI no invasivo** (`createUniversalUiDesignAdapter`, contrato `A2uiDesignAdapter` en `src/sdui/a2ui.ts`): enriquece los `RichNode` del catálogo estándar de Google sin tocar el wire ni `A2UI_COMPONENTS` — tabs con indicador de activo real, jerarquía de botones/cards/inputs, iconos a vector canvas.
  - **Nivel B — catálogo firmado `universal-ui/v1`** (`https://elur.dev/a2ui/catalogs/universal-ui/v1/catalog.json`): 22 componentes `Elur*` (`ElurPage`, `ElurGrid`, `ElurSplit`, `ElurNavigationShell`, `ElurStatGrid`, `ElurFormGrid`, `ElurAppBar`, `ElurCard`, `ElurStatCard`, `ElurListItem`, `ElurButton`, `ElurBadge`, `ElurChip`, `ElurAvatar`, `ElurSwitch`, `ElurProgress`, `ElurSpinner`, `ElurSkeleton`, `ElurToast`, `ElurEmptyState`, `ElurSheetModal`, `ElurIcon`) con schemas, fallbacks declarativos y manifiesto Ed25519 (`signUniversalUiCatalogManifest`, `registerUniversalUiCatalog`).
  - **Acciones y bindings en catálogos custom**: los componentes custom bajan `action` a `events.press` (incluido `action.module` con `requiresPermission`, fail-closed según ADR-0243) y respetan `{ "@path" }`/`{ "@call" }` e interpolación `${/path}`.
  - **`sdui_schema` y MCP descubren el catálogo custom**: `compileSduiSchema` compone props/enums de catálogos registrados en los 5 formatos (json-schema/openai/anthropic/gemini/gbnf); el gateway acepta `designAdapter`/`catalogRegistry`, anuncia `customCatalogs`/`designEngine` en `sdui_catalog` y expone `checks` en `sdui_inspect`/`a2ui_inspect`.

- **Oráculo Taffy extendido** (`src/sdui/oracle.ts`, `native/layout-taffy/src/oracle.rs`):
  - Flag `+content` en el comando `layout` — columnas `cw`/`ch` de content-size real (retrocompatible con la salida de 5 columnas) que habilitan la regla `sdui.layout.clipped-by-parent` (clipping silencioso bajo `overflow:hidden`).
  - `estimateTextWidth` por categorías de glifo (narrow/space/minúsculas/dígito tabular/mayúsculas/wide/CJK, bold ×1.06) — error típico de ±20 % a ~±7 % frente al factor plano anterior.
  - `runExtendedOracleChecks` — pasadas multi-escenario en <3 ms (multi-viewport, SafeArea iOS, fontScale 1.35, RTL) con `designRules`/`computeDesignScore` (0–100) y `safeAreaRules`; nuevas reglas `grid-track-overflow`, `occluded-interactive` (overlap position-aware), `safe-area-intrusion`, `font-scale-break`, `touch-spacing`, `interactive-contrast`, `tab-active-distinction`, `primary-competition`, `spacing-rhythm`, `flat-bullet-wall` y `desktop-line-length`.

- **`fontVariant` — nueva clave de estilo aditiva** (`src/ir/schema.ts`, `src/ir/catalog.ts`): `fontVariant: "normal" | "tabular-nums"` para dígitos de ancho uniforme vía feature OpenType `tnum` (KPIs y contadores que no "bailan"). Web/SSR por CSS `font-variant[-numeric]`, Android por `TextView.fontFeatureSettings = "tnum"`, Linux por CSS GTK `font-variant-numeric` (alimenta render y medida Pango); Windows degrada documentado (WinUI 3 no expone features OpenType). Aditivo — sin bump de `IR_VERSION` (precedente `accentColor`, ADR-0225).

- **Canvas en Linux GTK4** (`targets/linux/src/elur_applicator.cpp`): nodo `canvas` con `GtkDrawingArea` + Cairo — parser SVG path completo (M/L/H/V/C/S/Q/A/Z con arcos elípticos convertidos a Bézier cúbicas), colores hex/rgb(a)/named y transforms; la prop `draw` pasa a `exact` en la matriz de capacidades.

### Fixed

- **Paridad de medida de texto y canvas en los 4 hosts**: `ceil()` en `MeasureSpec` de Android y `measureLeaf` de Windows (wraps subpíxel espurios), medida Pango por ancho natural en Linux (ellipsis falsos en pills `maxLines=1`), `max(lineMax, lineWidth)` en Android; `replayCanvas` web DPR-aware (backing store = css × devicePixelRatio) con repintado al cambiar width/height y caps/joins round; `ElurCanvasView` Android añade `arc`/`svgPath` y `parseElurColor` acepta `rgb()/rgba()`; `ElurScrollView.syncContentExtent()` fija `layoutParams.height` + `requestLayout()` (contenido de scroll cortado).
- **`buildText` de `@elurjs/universal-ui` materializa `tabularNums`**: el token tipográfico del rol (`display`/`caption`/`mono`) y el opt explícito emiten `fontVariant: "tabular-nums"` al IR — antes eran código muerto y el oráculo nunca medía en tabular.

## [0.5.11] — 2026-12-08

### Fixed

- **`@elurjs/sdui-server` — guards contra crashes en MCP y Node handler** (`packages/sdui-server/src/gateway.ts`): `tools/call` envuelto en try/catch que devuelve error JSON-RPC `-32602` en vez de tumbar la conexión, y `toNodeHandler` responde `500` JSON controlado si `gw.fetch` rechaza en vez de colgar la respuesta.
- **`@elurjs/camera` — retrocompatibilidad Android**: `ElurCameraModule` vuelve a aceptar el `ElurActivityResultGate` de 2 argumentos de hosts integrados antes de `0.5.8`, manteniendo la variante con `onError` cuando está disponible.

## [0.5.10] — 2026-12-07

### Security

- **`ADR-0243` — Cierre integral de seguridad y hardening (`docs/AUDITORIA-2026-12-07-CHECKLIST.md`)**:
  - **Fail-closed en `action.module` y push `requestPermission`** (`src/sdui/envelope.ts`, `src/sdui/a2uiSurface.ts`): validación estática y en runtime contra `manifest.modules`, `grants.modules` y `grants.hosts`; módulos sensibles (`secure_storage`, `auth_session`, `crypto`, `kv`, `http`) bloqueados por defecto salvo concesión explícita; `handlePermissionPush` respeta `grants.permissions`.
  - **Anti-IDOR cross-user/tenant en TS, Go y Python** (`packages/sdui-server/src/gateway.ts`, `server-sdks/go/gateway.go`, `server-sdks/python/elur_sdui_server/gateway.py`): validación estricta de `surfaceId`/`doc` contra `^[A-Za-z0-9_-]+$` (bloquea inyección de claves `u:<tenant>:<user>:<id>`) y saneo de `:` en `formatScopeKey`.
  - **Cierre de bypass PoP y Root Keys vacías en Python y Go** (`server-sdks/python/elur_sdui_server/{gateway,crypto}.py`, `server-sdks/go/{gateway,crypto}.go`): `require_action_pop` exige sesión registrada (HTTP `401`) y `/admin/keyset` + `/admin/epoch-reset` rechazan fail-closed cuando `rootPublicKey` no está configurada.
  - **Cadena de confianza y anti-rollback** (`src/sdui/trust.ts`, `src/sdui/client.ts`): `intersectGrants()` interseca `permissions`, `resolveAnchorKey` bloquea root keys revocadas aunque se omita `sig.kid`, `verifyTrustChain` preserva invariancia de `tenant` en sub-delegaciones, `verifyA2uiFrames` verifica `first.seq <= floor` y homogeneidad de `surfaceId`, y `fetchServed` aísla `EpochSeqStore` por `sdui:<docId>`.
  - **RFC 9421, `/session`, `/publish`, `/rpc/agent`, JWT y scaffolds** (`src/sdui/signer.ts`, `packages/sdui-server/src/{gateway,auth}.ts`, `cli/create-server-templates.mjs`, `examples/crud-ai/server.ts`): `created` obligatorio y cobertura de query en `/actions` en los 3 SDKs; `POST /session` autenticado y sin sobrescritura (`409`); bloqueo de override de `config.manifest` en `/publish`; autenticación en `/rpc/agent`; `allowQueryToken` restringido a `/stream` + `exp` obligatorio + `readCookie` seguro en `auth.ts`; retirada de `corsOrigins: "*"` en `0.0.0.0`; corrección de prototype login bypass, Control Plane auth, CORS `OPTIONS` y límite de upload en `examples/crud-ai/server.ts`.
  - **Hardening nativo, Taffy FFI y XML** (`native/layout-taffy/src/{lib,grid_parse}.rs`, `src/native/hostArtifacts.ts`, `targets/{android,linux,windows}`, `packages/*`): cota `MAX_GRID_REPEAT_COUNT = 256` y `catch_unwind` en C-ABI Taffy; regex estricta en `appPermissionsToAndroidRefs`; lectura streaming acotada contra OOM en `gateway.ts`, `toNodeHandler`, `ElurHttpModule`, `ElurFilesModule`, `ElurCameraModule` y Python `_read_body`; `https://` estricto en `ElurAuthSessionModule`; stripping de `Authorization`/`Cookie` en redirects cross-origin y guard SSRF en `ElurRealtimeModule`; archivos temporales `0600` en cache dir en Linux `camera`/`microphone`; `--` y validación de atributos en `secret-tool`; `hexEncode` anti-wildcard en Windows `secure-storage`; bloqueo CRLF en WinHTTP `realtime`; `allowBackup="false"` en Android; chequeo de `RAND_bytes` en Linux `crypto`.

### Fixed

- **Concurrencia y estabilidad en servidores y SDKs**: corregido data race en Go `handleAction` + mutex/temp atómico en `FileStore`; `verifyExpected` en `@elurjs/sdui-server` verifica claves activas del `SignedKeyset` rotado; `scopedLiveItems` persistido en `SduiServerStore` y evicción FIFO acotada de nonces/hashes; paridad de las 14 herramientas MCP entre stdio (`cli/sdui.mjs`) y HTTP (`/mcp`).
- **Plugins y hosts (QuickJS/Hermes, Android, Linux, Windows, Web)**: `decodeBase64` puro JS en `@elurjs/camera` y `@elurjs/microphone`; `ElurAuthSessionModule.cancelPendingIfResumed()` en `MainActivity.onResume()`; `Content-Type` case-insensitive en `ElurHttpModule`; `onError` en `ElurActivityResultGate`; promesas y sincronización en `ElurMicrophoneModule`; `askedBefore` post-respuesta en `ElurPermissionsModule`; claves sin colisión + `KeyInfo` en `ElurSecureStorageModule`; `poll()` + RAII `mmap` + `maxDimension` en Linux V4L2; `pw-record` en `record` Linux; cierre sin UAF en `realtime` Linux/Windows; `OFN_NOCHANGEDIR` en Windows `files`; `base64` y `wpath` en Windows `microphone`; `NonPackaged` en Windows `permissions`; Base64 por chunks en Web; `expectedRedirectUri` y errores no-JSON en `src/auth/oauth.ts`.
- **Sincronización documental y de versiones**: alineado `server-sdks/python` y todos los paquetes a `0.5.10`, actualizados `ESTADO.md`, `SECURITY.md`, `SDUI-ARQUITECTURA.md`, `PROPUESTA-SDUI-A2UI-ESTANDAR-IA.md`, `SKILL.md`, `spec/SDUI-GATEWAY-SPEC.md`, `spec/gateway.openapi.yaml`, `README.md`, `INSTALACION-Y-DEV.md`, `cli/commands.mjs`, nuevos `README.md` en los 8 plugins y nueva lane de paridad `tests/parity/sdui-audit-05x.js`.

## [0.5.9] — 2026-12-06

### Fixed

- **Auto-registro Web de plugins opcionales (`index.web.ts`)**: añadidos barrels `src/index.web.ts` en `@elurjs/camera`, `@elurjs/files`, `@elurjs/microphone`, `@elurjs/permissions` y `@elurjs/secure-storage` para auto-registrar sus módulos en bundles `--platform web`, junto con alineación lockstep del workspace y `bun.lock`.

## [0.5.8] — 2026-12-06

### Fixed

- **Linux V4L2, enlace C++ de registrars y auto-registro circular en Web**: captura nativa V4L2 en `packages/camera/linux/elur_camera_module.cpp`, ejecución asíncrona en hilos worker para `files` y `microphone` en Linux, corrección de enlace de registrars C++ en Linux/Windows y eliminación de ciclo de imports en `registerWebModule` en `packages/*/src/web.ts`.

## [0.5.7] — 2026-12-06

### Fixed

- **Manifiesto A2UI por defecto (`a2ui.module`)**: añadido `"a2ui.module": {}` a `DEFAULT_A2UI_MANIFEST` en `@elurjs/sdui-server` y `cli/sdui.mjs`.

## [0.5.6] — 2026-12-06

### Fixed

- **Captura Android sin bloqueo `resolveActivity`, `@elurjs/location` y `prepack` de `@elurjs/sdui-server`**: lanzamiento directo de intents de cámara en Android (`ElurCameraModule.kt`, `ElurFilesModule.kt`) evitando bloqueos por visibilidad de paquetes API 30+, corrección de imports en `@elurjs/location` hacia `@elurjs/universal/native`, y hook `prepack` en `packages/sdui-server/package.json`.

## [0.5.5] — 2026-12-06

### Added

- **Nuevos paquetes opcionales `@elurjs/camera` y `@elurjs/microphone`, captura de cámara en `@elurjs/files` y `action.module` declarativo en A2UI**: soporte de captura de foto/video y grabación de audio en Android, Web, Linux y Windows más invocación declarativa `action.module` en `src/sdui/a2ui.ts`, `src/sdui/a2uiSurface.ts` y `src/sdui/schemaCompiler.ts`.

## [0.5.4] — 2026-12-06

### Added

- **Permisos declarativos en `elur.app.json` (`permissions: [...]`) auto-inyectados en `AndroidManifest.xml`** (`src/native/hostArtifacts.ts`, `cli/gen-host-integration.mjs`): declarar `"permissions": ["location", "camera", "microphone"]` (o cualquier nombre del catálogo estándar / `"android.permission.*"`) en `elur.app.json` ahora materializa automáticamente los `<uses-permission>` exactos dentro del bloque gestionado `<!-- BEGIN ELUR MODULE PERMISSIONS -->` de `AndroidManifest.xml` sin editar XML manualmente ni inyectar permisos innecesarios que rechace Google Play.

## [0.5.3] — 2026-12-06

### Fixed

- **Compilación Android (`ElurRenderer.kt` + CMake en workspaces)** (`targets/android/app/src/main/java/com/elur/universal/ElurRenderer.kt`, `cli/lib-platforms.mjs`):
  - Corregida la invocación de `callEventHandler` en `wireSwipeActionTarget` (`swipeActions`) con firma completa `(handler, "swipeAction", "user", data, ch.continuous, ch.payload, "node:$id")`.
  - `scaffoldAndroidTarget` genera `CMakeLists.txt` con resolución automática de `ELUR_NATIVE_DIR` tanto en apps standalone (`app/node_modules/@elurjs/universal/native`) como en workspaces npm/bun (`../node_modules/@elurjs/universal/native`), permitiendo compilar `libelur_layout_taffy.a` y el APK con `elur build --target android --apk` sin intervención manual.

## [0.5.2] — 2026-12-06

### Fixed

- **Paridad completa de MCP Streamable HTTP (`POST /mcp`) en `@elurjs/sdui-server`** (`packages/sdui-server/src/gateway.ts`, `packages/sdui-server/src/index.ts`, `cli/create-server-templates.mjs`): implementadas en `tools/call` las tools `sdui_publish`, `a2ui_publish`, `a2ui_request_permission`, `sdui_catalog`, `sdui_validate`, `sdui_inspect` y `a2ui_inspect` (con evaluación geométrica Taffy 0.14 WASM + contraste WCAG AA). Los servidores `--server ts` y `--server js` cargan `layout_oracle.wasm` automáticamente en `createSduiGateway({ oracle })`.
- **Resolución de paquetes hoisted en workspaces npm/bun/pnpm/yarn** (`cli/lib-platforms.mjs`, `cli/gen-host-integration.mjs`): `resolveElurPkgDir`, `importToolchainModule`, `resolveHermescBin` y `collectManifests` ahora reconocen la raíz del workspace (`findWorkspaceBoundary`), permitiendo `elur add android|linux|windows` y registro automático de plugins (`@elurjs/permissions`, `@elurjs/files`, `@elurjs/secure-storage`) dentro de `app/` sin duplicar `node_modules`.
- **Shell cliente generado (`cli/create-app.mjs`)**: `onAction` propaga la promesa de `reportAction` y lanza en HTTP `>= 400` para soportar mutaciones declarativas A2UI (`action.mutation` `pending` + rollback), y conecta `window.focus` / `notifySurfaceFocus()` a `activeSurface.notifyFocus()` para `createSurface.onFocus`.
- **Esquema MCP (`src/sdui/schemaCompiler.ts`)**: `sdui_schema` ahora expone `action.mutation`, `action.requiresPermission`, `action.permission`, `action.functionCall`, `createSurface.onMount` / `onFocus` / `theme` / `sendDataModel` y el mensaje `requestPermission`.

## [0.5.1] — 2026-12-06

### Added

- **Motor declarativo interno de permisos y ciclo de vida en SDUI v2 y A2UI v1.0** (`src/sdui/permissions.ts`, `src/sdui/intents.ts`, `src/sdui/envelope.ts`, `src/sdui/a2ui.ts`, `src/sdui/a2uiSurface.ts`):
  - Catálogo estándar de 10 permisos (`location`, `location_precise`, `location_background`, `camera`, `microphone`, `notifications`, `photos`, `contacts`, `calendar`, `bluetooth`), puente `PermissionEvaluator` (`registerPermissionEvaluator` / `getPermissionEvaluator`, fail-closed `unavailable` sin proveedor instalado) e intent `{ permission: { action: "check" | "request" | "openSettings", name?, statusSignal?, abortIfDenied? } }`.
  - Hooks declarativos de ciclo de vida en SDUI (`doc.onMount`, `doc.onFocus`, omitidos en `mode: "static"`) y A2UI (`createSurface.onMount`, `createSurface.onFocus` disparado vía `surface.notifyFocus()` tras volver de Ajustes del SO).
  - Precondición `action.requiresPermission` (bloquea eventos/mutaciones optimistas si el permiso no es `"granted"`), acción `action.permission` (`check` / `request` / `openSettings`), y mensaje push en vivo `requestPermission` (con `statusPath`, `deniedMessage` y `onResultEvent` hacia el agente en cualquier momento de la conversación).
  - Validación fail-closed `grants.permissions` (`sdui.grant.permission`) en `validateEnvelope`.
- **Nuevo paquete opcional `@elurjs/permissions`** (`packages/permissions/`): API programática unificada (`checkPermission`, `requestPermission`, `checkPermissions`, `requestPermissions`, `openAppSettings`, `createPermissionEvaluator`, `createMemoryPermissionEvaluator`), auto-registro automático en el motor SDUI/A2UI del core, y bindings nativos en las 4 plataformas (Android `ElurPermissionsModule.kt` sobre `ElurPermissionGate`, Web Permissions/Media/Geolocation/Notification API, Linux y Windows ConsentStore + `ms-settings:privacy`).
- **Nuevo paquete opcional `@elurjs/files` + `ElurActivityResultGate` en Android** (`packages/files/`, `targets/android/.../ElurActivityResultGate.kt`): el selector nativo de archivos e imágenes (`pickFiles`, `pickImage`, `pickedFileToElurFile`) se extrae fuera de `@elurjs/universal` core hacia `@elurjs/files` (Android SAF sobre `ElurActivityResultGate`, Web `<input type="file">`, Linux `zenity`, Windows `GetOpenFileNameW`), desacoplando `MainActivity.kt` y manteniendo en el core únicamente `ElurFormData` / `ElurFile` / `ElurBlob`.

### Changed

- **Core `@elurjs/universal` más ligero**: `pickFiles`, `pickImage` y `pickedFileToElurFile` pasan a importarse desde `@elurjs/files` (paquete opcional); el core conserva `ElurFormData` / `ElurFile` / `ElurBlob` en HTTP.

## [0.5.0] — 2026-12-06

### Added

- **`ADR-0242`** ([docs/adr/0242-auth-sesiones-mutaciones-a2ui-multipart-y-data-layer.md](docs/adr/0242-auth-sesiones-mutaciones-a2ui-multipart-y-data-layer.md)): pilares completos para aplicaciones reales en producción (auth/sesiones aisladas, mutaciones A2UI, multipart/files, capa de datos cliente, gestos/caché Android y CRUD de referencia).
- **Sesiones multi-usuario aisladas en los 3 SDKs de servidor (`TS/JS`, `Go` y `Python`)**:
  - `SduiUserPrincipal` / `SduiSessionScope` / `formatScopeKey` (`u:<tenant>:<user>:<id>`), `authenticateUser` y `requireUserAuth` sobre el Data Plane (`/poll`, `/serve`, `/stream` SSE y `/action`), aislando streams SSE e historiales por `(tenantId, userId, surfaceId)` e inyectando `user` verificado en `onAction`.
  - Nuevo [packages/sdui-server/src/auth.ts](packages/sdui-server/src/auth.ts): `createJwtUserAuthenticator`, `signUserJwt` y `verifyUserJwt` (HS256 + EdDSA sobre WebCrypto, cero dependencias).
  - Paridad completa en [server-sdks/go/gateway.go](server-sdks/go/gateway.go) (`PublishA2UIScoped`, `PublishDataPatchScoped`, `PublishEnvelopeScoped`) y [server-sdks/python/elur_sdui_server/gateway.py](server-sdks/python/elur_sdui_server/gateway.py).
- **Nuevo paquete opcional cliente `@elurjs/secure-storage`** (`packages/secure-storage/`): almacenamiento cifrado de tokens y secretos respaldado por el SO (Android Keystore AES-256-GCM, Windows Credential Manager DPAPI, Linux Secret Service y WebCrypto AES-256-GCM no extractable en memoria; fail-closed cuando no está disponible).
- **OAuth 2.0 + PKCE (RFC 7636 S256)** (`src/auth/oauth.ts`, `ElurAuthSessionModule.kt`): `generatePkcePair`, `buildAuthorizationUrl`, `parseAuthCallback`, `exchangeAuthorizationCode`, `refreshAccessToken`, `openAuthSession` (Chrome Custom Tabs + deep link en Android) y `runOAuthPkceFlow`.
- **Ciclo declarativo de mutaciones A2UI (`idle → pending → success | error`)** (`src/sdui/a2ui.ts`, `src/sdui/a2uiSurface.ts`): `action.mutation` deshabilita el botón automáticamente mientras `pending === true`, aplica parches optimistas en `batch()` y realiza **rollback automático** exacto al valor previo si la mutación falla o expira (`timeoutMs`).
- **Subida `multipart/form-data` y selector nativo de archivos/imágenes** (`src/native/http.ts`, `src/native/files.ts`, `ElurHttpModule.kt`, `ElurFilesModule.kt`): `ElurBlob`, `ElurFile`, `ElurFormData`, `encodeMultipartFormData`, soporte binario `bodyBase64` en `http.request`, y `pickFiles` / `pickImage` / `pickedFileToElurFile` (Android SAF `ACTION_OPEN_DOCUMENT` + fallback Web `<input type="file">`).
- **Capa ligera de datos cliente (`useQuery` / `useMutation` / `QueryClient`)** (`src/data/index.ts`): caché reactiva sobre signals, `staleTimeMs`, deduplicación de peticiones in-flight, retry exponencial, invalidación por prefijo y mutaciones con optimismo/rollback (`onMutate` → `onError`).
- **Gestos de lista y caché de imágenes en disco en Android** (`ElurListView.kt`, `ElurImageService.kt`, `ElurRenderer.kt`, `src/backends/web/index.ts`): `swipeActions` nativo con `ItemTouchHelper` (`left`/`right` con fondo y etiqueta), caché LRU en disco de 50 MiB por SHA-256 de `(src, bucket)` en `ElurImageService`, y `placeholderColor` inmediato en Android y Web.
- **Comando `dev` unificado en workspaces y ejemplo oficial CRUD completo**: `elur dev-workspace` (`cli/dev-workspace.mjs`, registrado como `"dev": "elur dev-workspace"` en workspaces `--mode universal-ai` / `--mode hybrid`) y aplicación de referencia [examples/crud-ai/](examples/crud-ai/README.md) (login JWT + sesiones aisladas + SQLite + mutaciones A2UI + subida multipart + `useQuery`/`useMutation`).

## [0.4.9] — 2026-12-06

### Fixed

- **Base mínima `@types/node@^22.0.0` en scaffolds `--server ts` y `--server js`** (`cli/create-server-templates.mjs`): se publica el paquete con `@types/node@^22.0.0` (LTS mínimo) alineado con el test de conformidad `G3`.

## [0.4.8] — 2026-12-06

### Changed

- **Versiones de toolchain en scaffolds `--server ts` y `--server js`** (`cli/create-server-templates.mjs`): `--server ts` actualiza `devDependencies` a `typescript@^7.0.2` y `tsx@^4.23.13` (manteniendo `@types/node@^22.0.0` como base LTS mínima); `--server js` conserva únicamente `@types/node@^22.0.0` sin arrastrar `tsx` ni `typescript`.

## [0.4.7] — 2026-12-06

### Fixed

- **Binario `elur` en workspaces bajo Bun/pnpm isolated linker** (`cli/create-server-templates.mjs`): el `package.json` raíz del workspace ahora declara `"devDependencies": { "@elurjs/universal": "^0.4.7" }`, garantizando que `node_modules/.bin/elur` quede enlazado en la raíz del workspace (además de `app/`) para que `bun run tck:server` y `bun run keys:rotate` funcionen out-of-the-box con los 4 servidores (`ts`, `js`, `go`, `py`) bajo Bun, npm, pnpm y yarn.
- **Dependencias de ejecución en `--server ts`** (`cli/create-server-templates.mjs`): `server/package.json` ahora incluye `tsx`, `typescript` y `@types/node` en `devDependencies`, evitando `tsx: command not found` al ejecutar `bun run dev:server` / `npm run dev:server`.
- **Directorio de trabajo en `--server js`** (`cli/create-server-templates.mjs`): `dev:server` ahora ejecuta `cd server && <pm> run dev` en lugar de `node server/src/index.mjs` desde la raíz, asegurando que `../contracts/keys/app.key` y `app.pub` se resuelvan correctamente.
- **Instalación directa en `--server py`** (`cli/create-server-templates.mjs`): `server/requirements.txt` apunta al subdirectorio oficial del tag en GitHub (`elur-sdui-server @ git+https://github.com/elurjs/elur-universal.git@v0.4.7#subdirectory=server-sdks/python`) para que `pip install -r server/requirements.txt` funcione sin esperar a PyPI.

## [0.4.6] — 2026-12-06

### Fixed

- **CLI `elur sdui *` en instalaciones npm (`ERR_MODULE_NOT_FOUND` de `previewPng.ts`)** (`src/sdui/previewPng.ts`, `packages/sdui-server/src/previewPng.ts`, `cli/sdui.mjs`): se movió `previewPng.ts` a `src/sdui/previewPng.ts` (incluido en el tarball publicado de `@elurjs/universal`) con re-export desde `packages/sdui-server/src/previewPng.ts`, eliminando la única importación `../packages/` del CLI público.
- **Resolución del binario `elur` en scripts raíz del workspace** (`cli/create-server-templates.mjs`): `tck:server` y `keys:rotate` ahora invocan `elur` directamente desde la raíz del workspace (donde `node_modules/.bin/elur` está hoisted) en lugar de hacer `cd app && elur ...`, evitando `elur: command not found` bajo `bun`/`npm` workspaces.
- **Módulo Go del SDK y `go.sum` en `--server go`** (`server-sdks/go/go.mod`, `cli/create-server-templates.mjs`): se corrigió el module path a `github.com/elurjs/elur-universal/server-sdks/go` (matching del tag `server-sdks/go/v0.4.6` en el monorepo) y `dev:server` ahora ejecuta `go mod tidy && go run ./cmd/server` para generar `go.sum` automáticamente en proyectos nuevos.
- **Colisión de puertos en tests unitarios paralelos (`G3-Py`)** (`tests/unit/test-sdui-fase2-server-tck.test.ts`, `tests/unit/test-sdui-hardening.test.ts`): se reemplazaron los rangos aleatorios superpuestos (`19500+random`) por puertos efímeros asignados por el SO (`getFreePort()` vía `node:net`), eliminando fallos intermitentes `401`/`404` al correr la suite completa en paralelo.
- **Permisos `DEBIAN/` en `elur package linux` bajo `umask 000`** (`cli/package-linux.mjs`): se fijan explícitamente permisos `0755` en el directorio `DEBIAN/` antes de invocar `dpkg-deb --build`.

## [0.4.5] — 2026-12-05

### Fixed

- **Instalación de dependencias en workspaces `--mode universal-ai` / `--mode hybrid`** (`cli/create-server-templates.mjs`, `cli/create-app.mjs`, `tests/unit/test-sdui-fase2-server-tck.test.ts`): el `package.json` raíz ahora declara `"workspaces": ["app", "server"]` (en `--server ts|js`) o `["app"]` (en `--server go|py`), permitiendo que `npm install` / `bun install` desde la raíz instale todas las dependencias del workspace en un solo paso, actualiza `tck:server` a `--tier GW-T3` y corrige el comando `siguiente:` impreso por `elur create`.
- **Documentación de instalación y desarrollo** (`docs/INSTALACION-Y-DEV.md`): actualizada a `0.4.x`, añadiendo el SDK de servidor en Python (`--server py` / `server-sdks/python`), retirando referencias obsoletas a `native/yoga/` y documentando el flujo de workspaces (`ts`, `js`, `go`, `py`).

## [0.4.4] — 2026-12-05

### Added

- **`ADR-0241`** ([docs/adr/0241-tck-gw-t3-estricto-preservacion-estado-a2ui-y-bench-audit.md](docs/adr/0241-tck-gw-t3-estricto-preservacion-estado-a2ui-y-bench-audit.md)): endurecimiento de conformidad `GW-T3`, preservación de estado efímero en `updateComponents` y auditoría JSON↔Markdown de benchmarks.
- **Hub público de benchmarks reproducibles (`benchmarks/`)**: [benchmarks/README.md](benchmarks/README.md) y [benchmarks/android-pulsefeed-1000/](benchmarks/android-pulsefeed-1000/README.md) con el código fuente de las 3 apps (`Elur`, `React Native 0.88.1`, `Flutter 3.47.0`), resultados JSON crudos (incluyendo todas las ráfagas `bursts[]` de Flutter) y capturas `mid-scroll`, verificados automáticamente por `cli/check-bench-json.mjs`.
- **Preservación de borradores, foco y selección en `updateComponents`** (`src/sdui/a2uiSurface.ts`): `preserveDrafts: true` por defecto sincroniza signals two-way vivas antes del remount estructural, y `A2uiMountHandle.{captureState,restoreState}` preserva `focusedNodeId`, `selectionStart`/`selectionEnd` y `scrollOffsets` (verificado por el nuevo escenario #13 en `benchmarks/sdui-maintenance-bench.mjs` — **13/13 PASS**).

### Fixed

- **Conformidad `GW-T3` verificada punto por punto** (`spec/elur-sdui-spec/CONFORMANCE.md`, `cli/tck-server.mjs`): separados los 8 checks obligatorios de `GW-T3` (SSE, MCP `initialize`/`tools/list`/`resources/list`/`prompts/list`/`prompts/get`, `GET /.well-known/agent.json`, `POST /interop/ag-ui`) de la extensión opcional `GW-T3+verify` (`--verify-tools`: `sdui_schema`, `sdui_simulate`, `sdui_diff`).
- **Paridad completa `GW-T3` en SDKs Go y Python + fix HTTP `413` en Python** (`server-sdks/go/gateway.go`, `server-sdks/python/elur_sdui_server/gateway.py`): añadidos `resources/list`, `prompts/list` y `prompts/get` en Go; añadidos `prompts/list`, `prompts/get`, `/.well-known/agent.json` y `/interop/ag-ui` en Python; drenaje real del socket en `_read_body()` para devolver `413` limpio sin `ECONNRESET` en `fetch()`.
- **Portabilidad del test G2 C-ABI en clones limpios** (`tests/unit/test-sdui-fase2-server-tck.test.ts`): ya no exige `.so` compilada localmente cuando corre solo contra los prebuilt `layout_oracle` y `layout_oracle.wasm`.

## [0.4.3] — 2026-12-05

### Added

- **`ADR-0240`**: registro normativo de elegibilidad Taffy en `ElurListView` (`RecyclerView`), arranque Android sin flash blanco/esqueleto (`reportFullyDrawn()`) y preservación R8 de `fbjni`/`SoLoader` ([docs/adr/0240-android-recyclerview-taffy-first-paint-y-r8-hermes.md](docs/adr/0240-android-recyclerview-taffy-first-paint-y-r8-hermes.md)).
- **Suite comparativa head-to-head en Android físico (`PulseFeed 1000`)**: [cli/bench-compare-android.sh](cli/bench-compare-android.sh) y reporte publicado [docs/benchmarks/2026-12-05-android-head-to-head-elur-vs-rn-vs-flutter.md](docs/benchmarks/2026-12-05-android-head-to-head-elur-vs-rn-vs-flutter.md) comparando Elur `0.4.3` (Hermes HBC 99 + `RecyclerView` + Taffy, sin Skia) vs React Native `0.88.1` y Flutter `3.47.0` en Debug y Release.

### Fixed

- **Elegibilidad Taffy completa en listas nativas `ElurListView` (`RecyclerView`)** (`src/reconciler/reconciler.ts`, `ElurListView.kt`, `elurLayout.cpp`, `tests/unit/test-native-list.test.ts`): habilitadas `flexShrink`, `flexBasis`, `minWidth`, `maxWidth`, `minHeight`, `maxHeight`, `rowGap` y `columnGap` en filas nativas (evitando la degradación silenciosa al carril JS `ScrollView` al usar `flex: 1` o `flexShrink: 1`), soporte de `styleBinds` dinámicos en hijos `<text>` de `<button>` y marcado dirty de hojas medidas al reciclar holders en `yogaRowLayout`.
- **Arranque Android sin flash blanco/esqueleto y TTFD real** (`ElurRenderer.kt`, `MainActivity.kt`): `drainMeasureBatch()` filtra vistas aún `null` eliminando 3 latches UI + 3 pasadas Taffy en vacío; `reportViewport()` deduplicado; `MainActivity` respeta `declaredEngine` en Debug, omite leer fuentes `.js` cuando corre bytecode `.hbc`/`.qjsc`, retiene el primer `OnPreDrawListener` hasta el primer contenido medido y dispara `reportFullyDrawn()` en `onFirstApply` real.
- **Compatibilidad R8 (`--minify`) con Hermes V1** (`src/native/hostArtifacts.ts`, `targets/android/app/proguard-rules-elur.pro`): añadidas reglas `-keep class com.facebook.jni.**` y `-keep class com.facebook.soloader.**` para evitar `ClassNotFoundException: com.facebook.jni.HybridData$Destructor` en APKs Release minificados.

## [0.4.2] — 2026-12-05

### Added

- **SDK oficial de servidor en Python (`server-sdks/python`, `elur-sdui-server`)**: implementación completa de `SDUI_GATEWAY_VERSION 1` y Crypto v2 (RFC 8785 JCS, Ed25519 con separación de dominio, anti-rollback `seqFloor`, cadena `prevHash` A2UI, PoP/WYSIWYS + aislamiento de datos no confiables, RFC 9421, SSE `/stream`, MCP Streamable HTTP `/mcp` y adaptador ASGI para FastAPI/Starlette/Uvicorn), **certificado al 100 % en GW-T3** contra `elur sdui tck-server` e integrado en `elur create --mode universal-ai --server py|python`.
- **Auditoría visual automática en el oráculo SDUI** (`src/sdui/oracle.ts`): contraste WCAG 2.1 AA (`sdui.a11y.contrast` con herencia de `backgroundColor`, composición alfa y umbral 4.5:1 / 3.0:1 en texto grande, exportando `contrastRatio`) + detección de texto truncado (`sdui.layout.text-truncated`) y cajas con altura insuficiente (`sdui.layout.text-cramped`).
- **Corpus CSS Grid Level 1 ampliado (7 → 12 casos, 43/43 totales)** (`tests/layout/corpus/css-grid.json`): añadidos `grid-auto-flow-dense`, `grid-nested-two-level`, `grid-auto-fill-sparse-tracks`, `grid-auto-flow-column` y `grid-minmax-zero-clamp` — **12/12 certificados contra Chromium real con 0 divergencias** y **0.00 px CLI↔WASM**.
- **Gate CI "First-Run Smoke Test" + `--frozen-lockfile`** (`cli/smoke-first-run.mjs`, `.github/workflows/ci.yml`, `.github/workflows/sdui-standard.yml`): valida coherencia `bun.lock`↔workspace, scaffold limpio sin `--local` y arranque real con respuesta HTTP 200, además de añadir el job `python-sdk` y la certificación GW-T3 de Python en CI.

### Changed / Removed

- **Retiro definitivo de Meta Yoga (`native/yoga/`) y limpieza de nombres legacy**: eliminados los 58 archivos C++ de Yoga y del oráculo legacy (`native/yoga/`, `native/layout/elur_layout_style.*`, `native/layout-oracle/*.cpp`), añadida licencia `native/layout-taffy/LICENSE` (MIT) y renombrados los wrappers de host a nombres agnósticos (`elur_layout_host.{h,cpp}` en Linux y Windows; `elurLayout.{h,cpp}`, `ElurRowLayout.kt` y `ElurRowScope.kt` en Android).

### Fixed

- **Contratos estrictos por proveedor en `elur sdui schema`** (`src/sdui/schemaCompiler.ts`): endurecidos Gemini (`responseSchema` sin `OBJECT` vacío ni `{}` sin `type`, `oneOf` → `anyOf`), Anthropic (`input_schema` sin `$schema`/`oneOf`/`{}`) y GBNF (bindings `@path`/`path`, `append`, `value`, `minValue`/`maxValue`/`steps`, `action`), cubiertos por pruebas recursivas por proveedor en `tests/unit/test-sdui-fase3-ai-native.test.ts`.
- **`check-doc-sync` en `spec/*.md` y `PENDIENTES.md`**: corregido `SPEC_INLINE_BLOCKS["parity-runs"]` (`126/126` en lugar de `undefined/undefined`), añadido guard que prohíbe `undefined`/`NaN` en cualquier bloque `docgen`, y marcados como cerrados `[x]` los ítems A2UI v1.0 ya implementados en `docs/PENDIENTES.md` §3.

## [0.4.1] — 2026-12-05

### Fixed

- **Scaffold `elur create --mode universal-ai --server ts|js|go`** (`cli/create-server-templates.mjs`): corregida la dependencia hardcodeada `@elurjs/sdui-server@^0.1.0` (que devolvía `ETARGET` en instalaciones limpias) y `v0.1.0` en `go.mod` — ahora ambos usan la versión lockstep vigente (`^${pkgVersion}` / `v${pkgVersion}`).
- **Compatibilidad estricta de OpenAI Structured Outputs** (`src/sdui/schemaCompiler.ts`): `elur sdui schema --format openai` ahora cumple todas las reglas documentadas de `strict: true` en todos los niveles (`additionalProperties: false`, `required` exhaustivo con el 100 % de las claves de `properties`, opcionales como uniones anulables `null`, `anyOf` en lugar de `oneOf`, y sin objetos abiertos ni keywords no soportadas). Añadida prueba recursiva de contrato en `tests/unit/test-sdui-fase3-ai-native.test.ts`.
- **Alcance honesto de CSS Grid Level 1 + rechazo fail-loud de `subgrid`** (`src/ir/schema.ts`, `src/sdui/oracle.ts`, docs/ADR-0239): aclarado que Taffy 0.14 cubre **CSS Grid Level 1** (sin `subgrid` de Level 2); `validateStyleValue` y `irToOracleInput` ahora rechazan `subgrid`/`masonry` explícitamente (`sdui.oracle.unsupported_grid_feature`) en lugar de degradar en silencio en el oráculo.
- **Cierre de fugas en `check-doc-sync`** (`cli/check-doc-sync.mjs`, `spec/ARCHITECTURE-SPEC.md`, `spec/EVIDENCE-AND-POSITIONING.md`): el gate de CI ahora verifica también los documentos públicos `spec/*.md` y la constante `SDUI_VERSION` (`2`), corrigiendo `SDUI_VERSION 1` → `2`, `positioned by Yoga` → `positioned by Taffy`, la tabla `style-keys` y el registro ADR hasta `0239`.
- **Reproducibilidad de `bun install --frozen-lockfile`**: sincronizado `bun.lock` con las versiones workspace `0.4.1`.

## [0.4.0] — 2026-12-05

### Added

- **Motor de layout unificado sobre Taffy 0.14 + C-ABI agnóstica (`ADR-0239`)**:
  - Nueva interfaz C-ABI común sin dependencias de motor en [native/layout/elur_layout.h](native/layout/elur_layout.h) (`ElurLayoutTree`, `ElurLayoutNode`, hooks `ElurMeasureFn`/`ElurBaselineFn`, `display:contents`, RTL, `overflow`, `reset_style` e introspección `elur_layout_engine_name` / `elur_layout_has_capability`).
  - Crate Rust [native/layout-taffy](native/layout-taffy/Cargo.toml) (`staticlib` + `cdylib` + CLI `layout_oracle` + WASM `layout_oracle.wasm` de **~422 KB**, `wasm32-unknown-unknown` sin WASI — **~7× más ligero** que el oráculo Yoga WASI de 2.9 MB).
- **Soporte nativo completo de CSS Grid Level 1 en todos los backends, hosts y oráculo**:
  - IR, validador y catálogo (`src/ir/schema.ts`, `src/ir/catalog.ts`, `spec/catalog.v1.json`): `display: "grid" | "block"`, `gridTemplateColumns`, `gridTemplateRows`, `gridAutoColumns`, `gridAutoRows`, `gridAutoFlow`, `gridColumn`, `gridRow`, `gridColumnStart`, `gridColumnEnd`, `gridRowStart`, `gridRowEnd`, `justifyItems`, `justifySelf`.
  - Soporte completo en el aplicador Web DOM (`src/backends/web/index.ts`), SSR (`src/ssr/html-applicator.ts`), oráculo SDUI (`src/sdui/oracle.ts`, `src/sdui/wasmOracle.ts` con `engine: "taffy"` y `supportsGrid: true`) y hosts nativos Linux GTK4, Android JNI (QuickJS + Hermes V1) y Windows WinUI 3.
  - Corpus CSS Grid (`tests/layout/corpus/css-grid.json`, **7/7 casos certificados contra Chromium real** con 0 divergencias) y suite integral `tests/unit/test-layout-taffy-grid.test.ts` + prueba en C puro `native/layout-taffy/tests/c_abi_test.c`.

### Changed

- **Oráculo renombrado a `layout_oracle` / `layout_oracle.wasm`** en `cli/layout-oracle.mjs`, `cli/sdui.mjs` y pipelines de CI (eliminando la descarga de 200 MB de `wasi-sdk`), conservando alias de compatibilidad `yoga_oracle` / `yoga_oracle.wasm`.
- **Meta Yoga (`native/yoga/`) pasa a fallback temporal excluido de los paquetes npm y builds por defecto** (`!native/yoga` en `package.json`), utilizable solo en desarrollo local si se solicita explícitamente (`ELUR_LAYOUT_ENGINE=yoga`) o en la suite diferencial Yoga↔Taffy (31/31 L1 verificados ≤ 0.5 px).
- **Migración completa de los 3 hosts nativos** (`targets/linux`, `targets/android`, `targets/windows`) a `native/layout/elur_layout.h` + `libelur_layout_taffy`.

## [0.3.4] — 2026-12-04

### Added

- **Verificación real de 3 carriles integrada dentro de `checkEjectPromoteEquivalence`** (`src/sdui/codegen.ts`):
  - Ahora compila y ejecuta realmente el componente TypeScript exportado sobre el parser real `` ui`...` `` + `createReconciler` (sin depender de `esbuild`, operativo en Node, Bun, navegadores y QuickJS-ng), verificando **invariante de montaje** (0 `emit`/`nav` antes de ningún gesto) y paridad exacta de señales, `emit` y `nav` frente al `SduiEnvelope` original y al promovido.
  - **Cobertura automática de guardas `cond`**: detecta las señales booleanas referenciadas en guardas `cond` de `doc.machines` y prueba automáticamente ambas ramas (guarda rechazada y guarda aceptada), además de aceptar escenarios extra vía `opts.initialStates`.
  - Nuevos campos `ejectedRuntimeEquivalent` y `scenariosRun` en `EquivalenceResult`, más diagnóstico fail-closed `sdui.equivalence.ejected_runtime_mismatch`.
- **Cobertura de formulario con máquina condicionada (`cond` + `do`)**:
  - Prueba de 3 carriles en Web DOM real (`jsdom` + `renderIR`) en `tests/unit/test-sdui-behavioral-and-o1.test.ts` (borrador incompleto → permanece en `borrador` sin emitir; borrador listo → avanza a `resumen` y emite `resumen.abierto`).
  - Cobertura en paridad QuickJS-ng (`tests/parity/sdui-fase4.js`, 63/63 OK) y escenario #12 en `benchmarks/sdui-maintenance-bench.mjs` (**12/12 PASS**).

### Fixed

- **Paridad total de guardas `cond` y efectos `do` en `elurMachine` y `simulateEnvelope`** (`src/sdui/codegenRuntime.ts`, `src/sdui/codegen.ts`, `src/sdui/feedback.ts`):
  - `elurMachine(name, spec, getCtx)` ahora ejecuta las transiciones a través del mismo motor `runIntents` que SDUI remoto: evalúa `tr.cond` contra el estado vivo de señales y ejecuta `tr.do` (`set`, `emit`, `nav`, `send` encadenado con cota anti-loop 16 y `module`).
  - `ejectEnvelopeToTs` enlaza el contexto reactivo (`__elurCtx`) en las máquinas exportadas y recolecta también los `emit` declarados en `doc.machines[*].states[*].on[*].do` para el tipo unión `Emit`.
  - `simulateEnvelope` ahora ejecuta eventos `{ kind: "send" }` directos mediante `runIntents` (respetando `cond` y `do`).

## [0.3.3] — 2026-12-04

### Added

- **Helpers de runtime DOM-free para código exportado** (`src/sdui/codegenRuntime.ts`, exportados en `@elurjs/universal` y `@elurjs/universal/sdui`):
  - `elurMachine(name, spec)` — `Signal<string>` reactiva con `.send(event)` real para statecharts exportados (`doc.machines`), directamente interpolable en `` ui`...` ``.
  - `elurExpr(expr, scope)` — evaluador reactivo de AST `Expr` complejos (`concat`, `if`, `get`, `len`, `clamp`, `interpolate`) dentro de thunks `() => ...` de `` ui`...` ``.
- **Verificación ejecutable de 3 carriles (`SDUI remoto` · `TS exportado en ui + Web DOM` · `promote`)**:
  - Prueba real en `tests/unit/test-sdui-behavioral-and-o1.test.ts` compilando el TypeScript generado con `esbuild`, ejecutándolo contra el `` ui`...` `` real y montándolo en `jsdom` con `renderIR`: verifica **0 efectos al montar** y **exactamente 1 ejecución tras cada clic real en el `<button>` DOM** (estado, `elurExpr`, transición de `elurMachine`, `emit` y `nav`), idéntico al envelope SDUI remoto.
  - Escenario #11 añadido al benchmark `benchmarks/sdui-maintenance-bench.mjs` (**11/11 PASS**) + cobertura QuickJS-ng en `tests/parity/sdui-fase4.js` (**63/63 OK**).

### Fixed

- **Eventos `@press` en `ejectEnvelopeToTs` (ejecución real en `` ui`...` ``)**:
  - Corregido el bug por el cual `ejectEnvelopeToTs` emitía `on:press=${...}` en vez de `@press=${...}`: el parser real `ui` solo registra eventos con prefijo `@` y trataba `on:press` como prop computada (disparando el handler al montar la pantalla antes de cualquier clic).
  - `checkEjectPromoteEquivalence` añade guardrail fail-closed (`sdui.equivalence.invalid_ui_event_syntax`) que rechaza cualquier atributo `on:<ev>=` en el código exportado.
- **Reactividad real en texto/props/estilos derivados, `send`, `from` y `when` en `eject`/`promote`** (`src/sdui/codegen.ts`):
  - Expresiones derivadas se emiten como thunks reactivos `${() => ...}` y estilos con `{ expr }` preservan reactividad por clave en `ui`.
  - Intents `{ send }` ahora transicionan la máquina local (`flow.send("submit")`) además de notificar `props.onSend`, y `{ set, from: "event.*" }` recibe el parámetro `(e: unknown)` en el handler.
  - Wrappers `when` se materializan mediante `display` reactivo (mismo contrato que `lower.ts` `mode:"live"`), e `import { ... } from "@elurjs/universal"` incluye exactamente los helpers utilizados.

## [0.3.2] — 2026-12-04

### Added

- **Verificación de equivalencia conductual en `eject → promote` y `sdui_diff`**:
  - Nuevas APIs `compareBehavior` y `deriveInteractiveProbes` en `src/sdui/feedback.ts` (exportadas desde `@elurjs/universal`): ejecutan sondas interactivas auto-derivadas (y guiones `events` opcionales) sobre el reconciliador real (`simulateEnvelope`) para detectar pérdidas silenciosas de mutación de señales, acciones `emit` o navegación incluso cuando el árbol visual es idéntico.
  - `diffEnvelopes` y la tool MCP `sdui_diff` (con parámetro opcional `events`) ahora incluyen `behavior: { equivalent, probesRun, changes, regressions }`, alertando pre-publish sobre regresiones de comportamiento.
  - `checkEjectPromoteEquivalence` verifica equivalencia estructural completa (`props`, `style`, `events`, `signals`, bindings resueltos) **y** equivalencia conductual vía `compareBehavior`, emitiendo diagnósticos `sdui.equivalence.behavior_mismatch` / `sdui.equivalence.structure_mismatch` ante cualquier divergencia.
- **Benchmark público y reproducible de mantenimiento iterativo**: `benchmarks/sdui-maintenance-bench.mjs` (10 escenarios extremo a extremo: A2UI v1.0 + `@checks`, preservación de borrador en formulario, escalado O(1) en 100/1.000/10.000 campos, simulación, `eject→promote` conductual, regresión silenciosa atrapada por `sdui_diff`, overflow en `yoga_oracle.wasm`, outbox offline, anti-replay/tamper fail-closed y publicación v2).
- **Suite unitaria dedicada**: `tests/unit/test-sdui-behavioral-and-o1.test.ts` + cobertura conductual en paridad QuickJS-ng (`tests/parity/sdui-fase4.js`).

### Fixed

- **Pérdida de comportamiento en `ejectEnvelopeToTs` / `promoteUiSourceToEnvelope`** (`src/sdui/codegen.ts`):
  - Soporte completo del formato canónico `RichNode.events` (`{ do: Intent[] }` y `{ handler }` vía `doc.handlers`), `{ expr: Expr }`, expresiones aritméticas/lógicas (`count.value = (count.value + 1)`, `!(flag.value)`, etc.), `send`, `nav`, `module` y máquinas de estado (`elurMachine`).
  - `promoteUiSourceToEnvelope` ahora preserva el orden exacto de intents en `node.events`, emite `{ expr: ... }` enlazables por `lowerDocument` y falla cerrado (`sdui.promote.unsupported_handler`) si una sentencia no es traducible (nunca la descarta en silencio).
- **Escalado real O(1) por `path` en `updateDataModel`** (`src/sdui/a2ui.ts`, `src/sdui/a2uiSurface.ts`):
  - Nuevo delta incremental `renderer.takeDataDelta(surfaceId)` que aplana únicamente el subárbol afectado por el JSON Pointer (`O(profundidad + |subárbol|)`), eliminando el recorrido completo `flattenModel` sobre claves hermanas.
  - Parche de un campo hoja sobre 10.000 campos reducido de ~7,36 ms a **~0,007 ms** (>1.000× más rápido, tiempo constante entre 100, 1.000 y 10.000 campos manteniendo 1 montaje y 1 op de render).

## [0.3.1] — 2026-12-04

### Added

- **`yoga_oracle.wasm` prebuilt en `@elurjs/universal`** (`native/layout-oracle/prebuilt/wasm/yoga_oracle.wasm`), compilado vía WASI (`-fno-exceptions`) con paridad verificada `0.0 px` frente al binario CLI nativo (`createWasmOracle`).
- **Binario Windows actualizado en `@elurjs/windows-x64`**: `elur-windows.exe` + `Microsoft.WindowsAppRuntime.Bootstrap.dll` y `yoga_oracle.exe` recién compilados en `build-hosts` incluyendo `ElurRealtimeModule`, `crypto` v1.1 y `Slider.step`.
- **Tags Git sincronizados**: `v0.3.1` y `server-sdks/go/v0.3.1`.

### Fixed

- **Windows linker**: enlace explícito de `crypt32.lib` en `elur_crypto_module_win.cpp` para `CryptBinaryToStringA`.
- **WASI reactor**: stubs WASI completos (`fd_fdstat_get`, `fd_prestat_get`, `fd_prestat_dir_name`) en `src/sdui/wasmOracle.ts` y `-fno-exceptions` en el target WASM de `native/layout-oracle/CMakeLists.txt`.
- **CI**: compatibilidad Go 1.23 en `server-sdks/go/crypto_test.go`, actualización de `bun.lock` y holgura de arranque en frío de Go en `test-sdui-fase2-server-tck.test.ts`.

## [0.3.0] — 2026-12-04

### Added

- **Criptografía SDUI/A2UI v2 (`SDUI_VERSION 2`, `A2UI_WIRE_VERSION 2`, ADR-0227..0229, 0236)**:
  - Canonicalización normativa **RFC 8785 (JCS)** + SHA-256 DOM-free, domain separation explícita (`SIG_DOMAINS`), context binding (`aud`, `docId`, `surfaceId`, `tenant`, `sessionId`, `notBefore`/`notAfter`), Hash-Chained Frames A2UI (`prevHash`/`snapshotHash`), modo binario **CBOR/COSE_Sign1** y corpus cross-language `tests/corpus/crypto-v2.json`.
  - Cadena de confianza **`Root → SignedKeyset (TUF M-of-N) → DelegationToken (UCAN)`** con atenuación `clientPolicy.grants ∩ delegatedGrants` y revocación sin redeploy.
  - Anti-rollback irrompible (**`SignedEpochReset`** + `kvEpochSeqStore` durable + `elur sdui reset-epoch`), separación estricta Control Plane / Data Plane (`--data-plane-only`, `--dev-autosign` restringido a dev loopback, auth Bearer + **RFC 9421 HTTP Message Signatures**) y canal cliente→agente con **Proof-of-Possession Ed25519 + WYSIWYS (`frameHash`) + aislamiento `untrustedInputPaths`**.
  - Confidencialidad opt-in **HPKE (RFC 9180 X25519 + HKDF-SHA256 + AES-256-GCM)**, agilidad PQC híbrida (`ed25519+ml-dsa-65`) y **Transparency Log Merkle (RFC 6962)** con pruebas de inclusión y checkpoints firmados.
- **Especificación del Gateway v1, Server TCK y SDKs multi-lenguaje (ADR-0230..0232)**:
  - `spec/SDUI-GATEWAY-SPEC.md`, OpenAPI 3.1 (`spec/gateway.openapi.yaml`), AsyncAPI 3.0 (`spec/gateway.asyncapi.yaml`), fuente única `spec/catalog.v1.json` (`gen:catalog-spec`/`check:catalog-sync`) y certificador **`elur sdui tck-server`** (`GW-T1`/`GW-T2`/`GW-T3`).
  - **`@elurjs/sdui-server`** (TypeScript/JavaScript ESM standalone Web-Standard `fetch(Request) -> Response` para Node 20+, Bun, Deno y Edge Workers) y **`github.com/elurjs/elur-sdui-go`** (Go 1.23+, cero dependencias externas), ambos certificados en `GW-T3`.
  - Stores persistentes de producción (**SQLite WAL nativo, PostgreSQL, Redis, FileStore Go**) y firmantes **AWS KMS, GCP Cloud KMS y HashiCorp Vault Transit**.
  - Nuevo flujo **`elur create --mode universal-ai|hybrid|static --server go|ts|js|none`**.
- **Capa AI-Native completa (ADR-0233..0235, 0237..0238)**:
  - Constrained decoding (`elur sdui schema` y tool MCP `sdui_schema` en `json-schema`, `openai`, `anthropic`, `gemini`, `gbnf`) y catálogos personalizados firmados (`defineCatalogComponent`, `SignedCatalogManifest`, `createCatalogRegistry`).
  - Cierre de A2UI v1.0 (`@index` en `list`, `Slider.steps` → `step` en los 4 aplicadores Web/Android/Linux/Windows, `ValidationResult.{code,severity}`, `SignerGrants.rendererFunctions`, rutas `/rpc/agent` y `/rpc/response`).
  - MCP de nueva generación (Streamable HTTP `/mcp`, Resources suscribibles + push, Prompts, `a2ui_call_renderer`), feedback loop visual e interactivo (`sdui_inspect` multi-viewport + wireframe SVG y rasterizador **PNG** `type: "image"`, `sdui_simulate`, `sdui_diff`).
  - Streaming progresivo autenticado (`createProgressiveFramer`, `skeletonComponent`), multi-superficie/multi-agente (`createSurfaceHost`/`createSurfaceSlot`), caché offline firmada + outbox PoP (`createSduiCacheStore`/`createActionOutbox`) y módulo nativo **`realtime`** (SSE en Android, Linux `libsoup-3.0` y Windows WinHTTP) eliminando polling de 400 ms.
  - Puente bidireccional IA ↔ Código: **`elur sdui eject`** y **`elur sdui promote`** con equivalencia IR verificable.
  - Interoperabilidad **A2A Agent Card (`/.well-known/agent.json`)**, adaptador **AG-UI (`POST /interop/ag-ui`)**, observabilidad **OpenTelemetry (`traceparent` + `GET /metrics`)** en TS y Go, y especificación abierta **`spec/elur-sdui-spec/`** (CC-BY-4.0 + OWFa 1.0).

## [0.2.9] — 2026-11-28

### Fixed

- **Web: overflow horizontal de scroll-views dentro de ramas
  `when`/`switch`.** El lowering restaura `display:flex` al mostrar la
  rama y el `scroll-view` no llevaba `flex-direction` — caía al default
  CSS `row`, los hijos se dimensionaban a max-content y el texto no
  envolvía (paridad rota con Android/Linux). El create-node del
  scroll-view ahora aplica `display:flex; flex-direction:column`, la
  semántica Yoga correcta.
- **A2UI: textos de componentes compuestos invisibles con tema oscuro.**
  Los labels internos de `ChoicePicker` (chips y lista), `Tabs`, el
  cierre `×` de `Modal` y los glifos de `Icon` no recibían
  `theme.textColor` — caían al color por defecto del sistema (oscuro,
  pensado para fondo claro) y quedaban ilegibles sobre temas oscuros
  en Android/Linux.
- **Linux GTK: texto del TextField multiline ilegible con tema oscuro.**
  El `GtkTextView` interno no heredaba el `color` del nodo (el tema del
  escritorio gana a la herencia CSS) y su fondo tapaba el del campo.
  Con estilo explícito el host propaga ahora color/caret al textview y
  vuelve su fondo transparente.
- **Linux GTK: borde del CheckBox unchecked invisible.** Solo el estado
  `:checked` recibía el `accentColor`; el borde del unchecked sale
  ahora teñido también, en paridad con el buttonTint de Android.
- **A2UI: los campos de texto pintaban el literal `null`.** Cuando la
  path bindeada de un `TextField` no existía en el dataModel, la signal
  valía `null` y el campo mostraba "null" en vez de vacío. El binding
  de texto hace ahora coalesce null→"" (numéricos/booleanos intactos).
- **`sdui_inspect` no reportaba los strict flex smells.** Las reglas
  `row+wrap con flexBasis sin flexShrink` y `texto largo en row sin
  flexShrink` solo aparecían como `console.warn` en runtime — el
  oráculo las emite ahora como `warn` (`sdui.oracle.flexstrict`).

## [0.2.8] — 2026-11-27

### Fixed

- **Android: el último carácter de textos wrap-content desaparecía en
  contextos compuestos** (labels de `CheckBox`, `Row[Icon+Text]` en
  botones A2UI). La medición off-UI redondeaba el ancho con
  `Math.round`, que puede quedar hasta 0.5px por debajo del advance
  real del texto: la vista renderizaba con ese ancho menos el padding
  y el último glifo saltaba a una segunda línea invisible — se
  perdía un carácter entero con espacio libre a la derecha, de forma
  dependiente de la parte fraccionaria del ancho de cada string.
  La medida usa ahora `ceil`, garantizando ancho suficiente.

### Added

- **El `AGENTS.md` generado documenta la región viva única del shell.**
  El `src/app.ts` del scaffold mantiene una sola superficie activa
  (cada `createSurface` o documento SDUI publicado reemplaza lo
  visible); la doc generada lo explicita e indica cómo componer N
  regiones simultáneas editando `src/app.ts`, que es frontera
  editable del consumidor.

## [0.2.7] — 2026-11-27

### Added

- **Descubribilidad responsive para agentes.** `sdui_catalog` emite una
  sección `responsive` con el contrato viewport (`vw`/`vh`
  auto-alimentados por el shell en signals SDUI y `/vw`//`/vh` en
  dataModel A2UI, enteros px, ejemplo `when`/`switch` y la trampa de
  `lineHeight` unitless como multiplicador). El scaffold `--template
  sdui` copia `docs/RESPONSIVE.md`, `docs/SDUI-ARQUITECTURA.md` y
  `docs/INSTALACION-Y-DEV.md` al proyecto consumidor y el `AGENTS.md`
  generado documenta el modelo responsive inline en vez de remitir a
  documentos dentro de `node_modules/`.

### Fixed

- **Referencias a ADRs internos eliminadas de los archivos del
  consumidor.** Los ADRs no viajan en el tarball npm (`docs/adr` está
  excluido), así que las menciones en `src/entry.ts`, `README.md` y
  `AGENTS.md` generados eran links muertos para el consumidor; el
  scaffold ya no las emite.
- **Catálogo del CLI desfasado por las meta-flags de ayuda.** El
  dispatch de `--help`/`-h`/`help` deja de usar el patrón literal
  `cmd === "…"` para que el test normativo de `CLI_COMMANDS` vuelva a
  pasar (fallo introducido en 0.2.6).

## [0.2.6] — 2026-11-27

### Added

- **Firma Ed25519 + anti-replay `seq` extremo a extremo en A2UI (ADR-0226).**
  `SignedA2uiFrame`, `a2uiSigPayload`, `verifyA2uiSignature` y
  `verifyA2uiFrames` autentican lotes completos y deltas `append:true`;
  `a2ui_publish` firma con la llave del proyecto y el gateway con
  `--require-sig` verifica firmas y hace cumplir `seqFloor` sin perder parches
  intermedios en `/poll`.
- **Tokens de tema por superficie en A2UI (`metadata.theme` en v1.0 / `theme`
  en v0.9, ADR-0226).** Soporta `colorScheme: "light"|"dark"`, `primaryColor`,
  `backgroundColor`, `cardColor`, `textColor`, `mutedTextColor`, `borderColor`
  y `padding` con contraste automático en labels de `Button`.
- **`Expr` `get` dinámico y `IntentContext.onEmit` (ADR-0226).** `{ get: [objExpr, keyOrIndexExpr] }`
  evalúa expresiones en la clave/índice bloqueando propiedades de prototipo;
  `onEmit(name, args)` recibe acciones `emit` no registradas explícitamente en
  `actions`.
- **`a2ui_inspect` con hidratación de deltas desde el gateway (ADR-0226).**
  Permite inspeccionar parches `updateDataModel`/`updateComponents` contra
  superficies ya publicadas sin reenviar `createSurface`.

### Fixed

- **Propagación de `flex` en wrappers `when`/`switch` (ADR-0226).** Los
  wrappers multi-rama propagan reactivamente `flex`/`flexGrow` de la rama
  activa sin colapsar a `0px` en Web/hosts reales, convergiendo con
  `yoga_oracle`.
- **`<button>` con hijos compuestos (`Row`/`Column`/`Icon+Text`) en Android y
  Linux + `borderRadius` en `<image>` Android (ADR-0226).** La absorción como
  label se limita a hijo único `text` (paridad Windows); hijos compuestos
  posicionan por Yoga dentro del botón, y `ElurImageView` recorta esquinas
  redondeadas por hardware (`ViewOutlineProvider` + `clipPath`).
- **Recuperación anti-regresión en `/poll` por `epoch` y puerto estricto en
  `elur sdui gateway` (ADR-0226).** Los clientes polling se recuperan
  automáticamente cuando el gateway reinicia con `rev < since` o nuevo `epoch`;
  el gateway falla cerrado ante `EADDRINUSE` salvo `--port-fallback`, y
  `--help`/`-h` imprime ayuda sin levantar procesos.
- **Validación estricta en `validateEnvelope`, `POST /action` y `a2ui_publish`
  (ADR-0226).** Reporta `props.text` (`sdui.prop.text`), claves de estilo en
  `props` o en kebab-case (`sdui.style.kebab`), corrige `paddingInline`/
  `paddingBlock` en `TextField`/`DateTimeInput` A2UI, suprime cascadas falsas
  `zero-size`/`touch-target` en nodos `unmeasured`, valida el esquema de
  `/action` y evita que mensajes A2UI rechazados se publiquen o consuman `rev`.
- **Scaffold `--template sdui` y `mountA2uiSurface.apply` (ADR-0226).** Cablea
  de fábrica `vw`/`vh` reactivos en SDUI y A2UI, autocompleta `surfaceId` en
  parches locales, reenvía `onEmit` a `/action`, verifica firmas A2UI en el
  cliente y corrige `docs/RESPONSIVE.md`.

## [0.2.5] — 2026-11-27

### Added

- **`accentColor` en el host Windows (ADR-0225).** El aplicador WinUI
  override los theme resources por instancia de `Slider`
  (`SliderTrackValueFill*`, `SliderThumbBackground*`), `CheckBox`
  (`CheckBoxCheckBackgroundFill/StrokeChecked*`) y `ToggleSwitch`
  (`ToggleSwitchFillOn*`) — tinte uniforme en todos los estados, paridad
  con el `ColorStateList` de Android. Sin la clave los overrides se
  retiran y vuelve el tema de la plataforma. Con esto las cuatro
  plataformas implementan el contrato completo.

## [0.2.4] — 2026-11-26

### Added

- **Rich `sdui_catalog` for A2UI and `Expr`.** `sdui catalog` / `sdui_catalog`
  now includes `exprSignatures` (exact shapes for all 37 `Expr` ops),
  complete A2UI message schemas, v0.9 vs v1.0 dynamic-value bindings,
  `Button.action` (`event` / `functionCall`) contracts, all 56 `Icon` names,
  per-component prop schemas, and optional `section` / `component` / `node` /
  `version` query filters.
- **`accentColor` style key (ADR-0225).** Tints the native interactive
  control under the node — slider track/thumb, checkbox/switch when checked:
  CSS `accent-color` on web, `progressTintList`/`thumbTintList`/
  `buttonTintList` on Android, per-node GTK CSS on Linux. Additive key (no
  `IR_VERSION` bump); backends that don't implement it ignore it.
- **A2UI default design tokens (ADR-0225).** The A2UI adapter now lowers
  components with a consistent cross-platform look instead of leaking each
  platform's native widget chrome: `Button` is filled (`#2563EB`, pill
  radius, white label propagated to descendant `Text` nodes — Android does
  not inherit color between Views), `TextField`/`DateTimeInput` get a
  unified box (border `#C6CBD6`, radius 8, white background, padding),
  `Slider`/`CheckBox` emit `accentColor`.
- **Web base font.** `ELUR_BASE_CSS` sets `font-family: system-ui` on
  `html` — without it the browser fell back to its factory serif (Times)
  while Android/Linux rendered the system sans for the same document.

### Fixed

- **Cross-platform control parity (ADR-0225).** Linux `<slider>` now accepts
  the `value` prop (previously only `progress` — Android/Web accept both, so
  A2UI sliders stayed pinned at 0 on Linux); Linux `entry`/`textview` no
  longer inherit the desktop dark theme's near-black background behind
  `#111` text (missing `background` reset in `BASE_CSS`); Android
  `ElurEditText` drops the Material underline/background chrome so the
  document style owns the box like on web/Linux; the Linux slider trough is
  normalized to light gray when `accentColor` is set (the dark desktop theme
  painted it black).
- **Linux desktop live-sync freeze when unfocused (ADR-0197 regression).**
  `targets/linux` wired `GtkWindow::notify::is-active` (keyboard focus) to
  `__elur_suspend`, halting `setInterval` timers (`/poll`) and frame flushes
  whenever the user clicked an IDE/browser next to the open window. Switched
  to `GdkToplevel::notify::state` (`MINIMIZED | SUSPENDED`).
- **Linux Ed25519 signature rejection on decimal floats under non-English
  locales (`es_*`, `fr_*`, `de_*`).** `gtk_init` reset `LC_NUMERIC` to the
  user locale after `main()`, causing QuickJS-ng float parsing/formatting in
  `canonicalJson` to corrupt decimals (e.g. `0.8`) and fail signature checks.
  `LC_NUMERIC=C` is now re-enforced after `gtk_init` (`onActivate`/`bootJs`).
- **Android `ScrollView can host only one direct child` crash.**
  `ElurScrollView` and `ElurHorizontalScrollView` now host children inside an
  internal `contentView` (`FrameLayout`, matching Linux `GtkFixed` and
  Windows `Canvas`), allowing `<scroll-view>` and static A2UI `List` roots to
  mount any number of direct children without crashing.
- **Multi-target bundle isolation (`elurApp.<target>.js`).** Concurrent
  `dev:linux`, `dev:windows`, and `dev:android` loops no longer overwrite each
  other's `generated/elurApp.js` platform bundle (`10.0.2.2` vs `127.0.0.1`).
- **Android first-run DX & clean crypto logs.** `elur add android` seeds
  initial JS assets so standalone Gradle/Android Studio builds do not fail
  with `FileNotFoundException: elurSignals.js`; `elur dev --target android`
  auto-builds and installs the debug APK on first run when absent on the
  device; `ElurCryptoModule` logs expected per-provider JCA misses at debug
  level instead of `Log.e`.
- **SDUI/A2UI MCP & gateway hardening.** Gateway enforces a request body size
  limit (`413 sdui.gateway.body_too_large`, default 1 MiB, `--max-body`);
  `sdui_publish` syncs `seqFloor` from the gateway across MCP restarts (fixing
  client anti-rollback rejections) and propagates `manifest` without
  overwriting diagnostics; A2UI interactive controls (`Button`, `TextField`,
  `Slider`, `CheckBox`, `DateTimeInput`) emit ≥44pt touch-target styles and
  labels cleanly under `a2ui_inspect`; unknown A2UI props (`sdui.a2ui.prop`),
  malformed `Button.action` (`sdui.a2ui.action`), and unknown `Expr` config
  options (`sdui.expr.option`) now emit actionable warnings.

## [0.2.3] — 2026-11-26

### Added

- **`sdui` scaffold: agent-friendly defaults.** `elur create --template sdui`
  now writes `.vscode/mcp.json` (VS Code MCP), `.cursorignore` +
  `.codeiumignore` (AI indexers skip `node_modules/`/`generated/`), an
  `AGENTS.md` section that bans reading `node_modules/` and documents
  `elur sdui catalog` as the no-MCP way to get the vocabulary, and an
  `README.md` SDUI section (gateway, catalog, inspect).
- **Every scaffold now emits per-client "always-on" rule files** so any
  AI agent loads the project rules on its very first prompt, whichever
  IDE/CLI it runs in: `CLAUDE.md` and `GEMINI.md` (`@AGENTS.md` import),
  `.github/copilot-instructions.md` (VS Code Copilot auto-attaches it)
  and `.cursor/rules/elur.mdc` (`alwaysApply: true`) — the latter two
  carrying the digest inline (no file-read required).
- **The Yoga oracle ships prebuilt** inside `@elurjs/universal`
  (`native/layout-oracle/prebuilt/<platform>-<arch>/`): `sdui_inspect` /
  `a2ui_inspect` get geometry diagnostics on Linux, Windows and macOS
  without cmake or a C++ toolchain on the consumer machine. Lookup order:
  `ELUR_ORACLE_BIN` → package prebuilt → `@elurjs/oracle-*` optional
  package → local cmake build (now also MSVC multi-config paths and
  `.exe`).
- **The `sdui gateway` persists its state** (`docs/.sdui-state.json`,
  gitignored): published docs, `rev`, `seq` floor, A2UI history and the
  action log survive a gateway restart instead of falling back to the
  on-disk seed.

### Fixed

- Clients no longer freeze on a stale page after a gateway restart: a
  `rev` regression is treated as a new epoch — the app resets its seq
  floor and refetches the live document (previously `rev <= revNum` was
  ignored forever and a restart reverted the UI to the seed page).
- `sdui.oracle` binary resolution on Windows: `yoga_oracle.exe` and
  multi-config build dirs (`build/Release`, `build/Debug`) were never
  found, so inspect degraded silently to `oracleAvailable:false`.

## [0.2.2] — 2026-11-23

### Fixed

- **`elur add` / `elur plugin add` on Windows no longer die silently**
  when the package manager resolves to a `.cmd` shim (e.g. Bun installed
  via `npm i -g bun`, which only provides `bun.cmd`). Node ≥ 20.12
  refuses to spawn `.cmd` files without a shell (CVE-2024-27980), so
  package-manager spawns now go through `cmd.exe` on Windows, which
  resolves `.exe`/`.cmd`/`.bat` via PATHEXT.
- The `elur add` failure message now reports the real spawn error
  instead of only printing a generic hint.

## [0.2.1] — 2026-11-23

### Changed

- **The `elur` toolchain no longer requires Bun** (ADR-0224). All CLI
  entrypoints run on Node.js 20+; Bun keeps working transparently when
  it is the invoking runtime.
- Bundling migrated from `Bun.build`/`Bun.resolveSync` to a shared
  esbuild wrapper (`cli/bundler.mjs`), used by the web, Android, Linux,
  Windows, SSR and SSG pipelines and by `gen-signals`/`gen-bundle`.
- The web dev server and the emitted `dist/ssr/server.js` now use
  `node:http` instead of `Bun.serve`.
- Generated MCP server configs now default to `"command": "node"`.
- Console hints, generated `AGENTS.md`/`README.md` and `elur add`
  installs now follow the consumer's package manager (npm, bun, pnpm or
  yarn), detected from lockfiles and the invoking user agent.
- `elur doctor` accepts Node.js 20+ or Bun as a valid runtime and audits
  only the platforms added to the project (prebuilt `*-x64` packages
  count as a valid host — no C++ toolchain required).

### Fixed

- CLI sub-commands propagate the child's exit code instead of dumping a
  `spawnSync` stack trace; a missing/existing directory or a failed
  build step now prints a single clean error line.
- Gradle invocation uses `gradlew.bat` on Windows hosts.
- The SSR server bundle no longer leaks dev-only peers (`vite`,
  `vitest`, `playwright`) and is self-contained.

## [0.2.0] — 2026-11-23

### Added

- **Modular platform packages** (ADR-0223): the monolithic package was
  split Capacitor-style —
  - `@elurjs/universal` — core, web backend, SDUI/A2UI, CLI (~777 KB).
  - `@elurjs/android` — Gradle/Kotlin/JNI project template + Hermes
    toolchain.
  - `@elurjs/linux` — GTK4 host sources + glue.
  - `@elurjs/linux-x64` — prebuilt `elur-linux` binary (`os`/`cpu`
    restricted).
  - `@elurjs/windows` — WinUI 3 host sources + glue.
  - `@elurjs/windows-x64` — prebuilt `elur-windows.exe` +
    `Microsoft.WindowsAppRuntime.Bootstrap.dll` (~2.1 MB total).
- `elur add <android|linux|windows|all>` installs the platform package,
  wires `dev:<target>`/`build:<target>` scripts and materializes
  `targets/android/`.
- `elur create` scaffolds a light core+web project (~56 KB); native
  platforms are opt-in via `elur add`.
- `elur build --target windows|linux` produces a ready-to-run
  `dist/<platform>/` output using the prebuilt host when available —
  no Visual Studio or CMake required (`--compile-host` forces a source
  build).
- CI workflow `build-hosts.yml` compiles the Linux and Windows hosts on
  their native runners and stages the six `npm pack` tarballs.

## [0.1.16] — 2026-11-23

### Fixed

- Windows host (WinUI 3): controls stretch correctly inside `ElurHost`,
  the native Button chrome is neutralized so Elur styles apply
  (ADR-0125), numeric style values are preserved, and the WinHTTP and
  Ed25519 paths were corrected.

## [0.1.15] — 2026-11-23

### Fixed

- SDUI gateway: `GET /` and `/favicon.ico` return `200` with a status
  document instead of `404`.
- Web dev server: `EventSource` is closed on `beforeunload`, avoiding
  stale reload connections.

## [0.1.14] — 2026-11-23

### Added

- Automatic free-port selection for the web dev server, the emitted SSR
  server and the SDUI gateway: when the preferred port is busy the CLI
  scans upward (+20) and reports the chosen port. `--strict-port`
  restores the fail-fast behavior.
- `elur inspect` now defaults to the dev-server port `3419`.

## [0.1.13] — 2026-11-21

### Fixed

- Documentation for compiling the Linux host from the installed package
  now points at the correct `node_modules/@elurjs/universal/targets/`
  paths.

## [0.1.12] — 2026-11-21

### Added

- Real native builds from the toolchain: `elur build --target linux`
  compiles `elur-linux` with CMake and `elur build --target windows`
  compiles `elur-windows.exe` with MSBuild on Windows.
- `elur dev` passes `--skip-host` by default (bundle-only hot loop);
  `--full` runs the native compile too.

## [0.1.11] — 2026-11-21

### Fixed

- `targets/windows` and `targets/linux` sources are shipped in the
  package `files`, so consumer projects can compile the hosts.
- `gen-qjsc` degrades gracefully when no QuickJS compiler is available
  (source-JS fallback).

## [0.1.10] — 2026-11-21

### Added

- `dev:windows` relaunches `elur-windows.exe` locally on Windows;
  the previous SSH flow (`ELUR_WIN_SSH`) remains as the remote option.
- `elur doctor` gained per-platform environment checks
  (web/android/linux/windows).

## [0.1.9] — 2026-11-21

### Added

- Scaffold parity for Windows: generated projects include
  `dev:windows`/`build:windows` scripts, and `doctor` covers
  Linux/Windows.

## [0.1.8] — 2026-11-20

### Added

- **A2UI v1.0 adapter** (ADR-0222): per-surface dialect detection
  (0.9 vs 1.0), `@`-directives, literal `{path}`/`{call}` semantics and
  bidirectional RPC (`a2ui.action` round trip).
- The A2UI version-detection guide ships in the `elur-sdui-mcp` skill
  and in the generated `AGENTS.md`.
- DevFest demo guide rewritten as a shareable walkthrough.

### Fixed

- The Windows catalog renders the real `Slider` control (MUXC) instead
  of a placeholder.

## [0.1.7] — 2026-11-20

### Changed

- `elur create` no longer copies framework-internal docs into consumer
  scaffolds.

## [0.1.6] — 2026-11-20

### Added

- `SDUI-ARQUITECTURA.md` and `RESPONSIVE.md` are shipped in the package
  and referenced by the scaffold.

## [0.1.5] — 2026-11-20

### Added

- Generated `AGENTS.md` now documents the code+surface architecture and
  the responsive (viewport/breakpoint) model.

## [0.1.4] — 2026-11-20

### Fixed

- Layout-oracle `row` case corrected.
- Scaffold `AGENTS.md` includes install/dev/build context, and the
  generated MCP configs were updated (Antigravity workspace, Cursor,
  OpenCode v2).

## [0.1.3] — 2026-11-20

### Added

- **Windows host parity push** (WinUI 3, verified live on Windows 10
  22H2 / Windows 11 23H2): `AutomationPeer` per node (selected,
  expanded, valueText, `accessible=false`), pinch gestures on all four
  backends, animated `nav-*` transitions, multiline `GtkTextView` and
  UTF-16 `maxlength` parity on Linux/Android, `text-input` crash
  resolved via code-only `IXamlMetadataProvider`, sticky headers and
  keyboard shortcuts in the applicator.
- TCK-UIA runner for Windows: **25/26 measured** on Windows 10 22H2
  (the remaining synthetic pan gesture requires real touch hardware).
- HUD/debug tooling (ADR-0221) — off by default.
- Installation and dev guides (`docs/INSTALACION-Y-DEV.md`).

## [0.1.2] — 2026-11-16

### Fixed

- npm packaging: `files` excludes build artifacts; `elur` bin and the
  `./sdui` export resolve correctly with `cwd` = consumer project.

## [0.1.1] — 2026-11-16

### Fixed

- Same-day republish correcting package metadata.

## [0.1.0] — 2026-11-16

### Added

- First public npm release of Elur Universal:
  - Fine-grained signals + the `` ui` `` tagged template → declarative
    IR (v10), single reconciler → Display List ABI (v11).
  - Web DOM backend and shared native bridge backend.
  - Android host (Kotlin/JNI, QuickJS-ng + Hermes HBC 99, native
    RecyclerView lists) and the first WinUI 3 Windows host.
  - Linux host (GTK4 + QuickJS-ng) with shared C++ CESM and Yoga layout.
  - Native modules ABI (v7) + plugin SDK (`elur plugin` commands,
    `elur.plugin.json`, generated registrant).
  - SDUI envelopes (v1) + A2UI v0.9 adapter, Ed25519 signing, gateway
    with SSE/poll and MCP tools (`elur sdui mcp`).
  - Router, SSR/SSG, worklets + scroll-driven animations, i18n as a
    workspace package (`@elurjs/i18n`).
  - TCK (`run-tck`), cross-engine parity suite (QuickJS-ng + Hermes) and
    divergence budgets enforced in CI.
  - `elur` CLI: `create`, `dev`, `build`, `doctor`, `inspect`,
    `sdui`, `plugin`, `engines`.

[0.2.1]: https://www.npmjs.com/package/@elurjs/universal/v/0.2.1
[0.2.0]: https://www.npmjs.com/package/@elurjs/universal/v/0.2.0
[0.1.16]: https://www.npmjs.com/package/@elurjs/universal/v/0.1.16
[0.1.15]: https://www.npmjs.com/package/@elurjs/universal/v/0.1.15
[0.1.14]: https://www.npmjs.com/package/@elurjs/universal/v/0.1.14
[0.1.13]: https://www.npmjs.com/package/@elurjs/universal/v/0.1.13
[0.1.12]: https://www.npmjs.com/package/@elurjs/universal/v/0.1.12
[0.1.11]: https://www.npmjs.com/package/@elurjs/universal/v/0.1.11
[0.1.10]: https://www.npmjs.com/package/@elurjs/universal/v/0.1.10
[0.1.9]: https://www.npmjs.com/package/@elurjs/universal/v/0.1.9
[0.1.8]: https://www.npmjs.com/package/@elurjs/universal/v/0.1.8
[0.1.7]: https://www.npmjs.com/package/@elurjs/universal/v/0.1.7
[0.1.6]: https://www.npmjs.com/package/@elurjs/universal/v/0.1.6
[0.1.5]: https://www.npmjs.com/package/@elurjs/universal/v/0.1.5
[0.1.4]: https://www.npmjs.com/package/@elurjs/universal/v/0.1.4
[0.1.3]: https://www.npmjs.com/package/@elurjs/universal/v/0.1.3
[0.1.2]: https://www.npmjs.com/package/@elurjs/universal/v/0.1.2
[0.1.1]: https://www.npmjs.com/package/@elurjs/universal/v/0.1.1
[0.1.0]: https://www.npmjs.com/package/@elurjs/universal/v/0.1.0
