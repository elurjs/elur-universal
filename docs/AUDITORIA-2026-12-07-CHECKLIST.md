# Auditoría `v0.3.0` → `v0.5.9` — Checklist de Remediación (2026-12-07)

| Campo | Detalle |
| --- | --- |
| Proyecto | Elur Universal (`@elurjs/universal`, `@elurjs/sdui-server`, plugins `packages/*`, `server-sdks/{go,python}`, `native/layout-taffy`, `targets/*`) |
| Rango auditado | 46 commits del 2026-12-04 al 2026-12-06 (`dc5b5e9`..`9449d5b`, `v0.3.0` → `v0.5.9`) |
| Fecha de auditoría | 2026-12-07 |
| Línea base de checks | `typecheck` OK · `check:doc-sync` OK · `check:catalog-sync` OK · `check-bench-json` OK · Vitest recientes 156/156 OK · `pytest` 4/4 OK · `cargo test` 4/4 OK · `test:parity` 126/126 OK (`go` no instalado localmente) |

Marcar `[x]` solo al completar implementación + test de regresión (unitario y paridad QuickJS/Hermes cuando aplique código DOM-free) + actualización documental correspondiente.

---

## Resumen por prioridad

| Prioridad | Categoría | Ítems |
| --- | --- | --- |
| **P0** | Vulnerabilidades críticas de seguridad | `SEC-01` .. `SEC-05` |
| **P1** | Vulnerabilidades altas y bugs críticos de runtime/servidores | `SEC-06` .. `SEC-12`, `BUG-01` .. `BUG-06` |
| **P2** | Hardening (DoS/crypto/FFI) y bugs de plugins/hosts por plataforma | `SEC-13` .. `SEC-17`, `BUG-07` .. `BUG-20` |
| **P3** | Documentación, ADRs, specs, lockstep, paridad y limpieza del repo | `DOC-01` .. `DOC-11`, `OPS-01` .. `OPS-04` |

---

## P0 — Vulnerabilidades críticas de seguridad (bloquean release)

- [x] **SEC-01 · Cerrar bypass de sandbox / `SignerGrants` en `action.module` y `requestPermission` push (A2UI)**
  - **Evidencia**:
    - `src/sdui/a2ui.ts:924-965` compila `action.module` como `{ emit: "a2ui.module", args: { call, args, ... } }` en vez de pasar por validación de módulos.
    - `packages/sdui-server/src/gateway.ts:153-155` y `cli/sdui.mjs:861-865` autorizan `"a2ui.module": {}` en `DEFAULT_A2UI_MANIFEST`.
    - `src/sdui/a2uiSurface.ts:260-275,330-382` invoca `resolveModule(modName)` directamente sin validar `grants.modules`, `grants.hosts` ni `manifest.modules`, permitiendo leer `secure_storage`, hacer `http.request` arbitrarios o activar cámara/micrófono y exfiltrar la salida por `onResultEvent`.
    - `src/sdui/a2uiSurface.ts:521-540` ejecuta push `requestPermission` sin validar `opts.validate?.grants?.permissions`.
  - **Remediación**:
    - Validar `action.module.call` contra `opts.validate?.manifest?.modules`, `opts.validate?.grants?.modules` y (si `call === "http.request"`) `opts.validate?.grants?.hosts` tanto en validación estática (`validateEnvelope` / lowering) como en runtime dentro de `a2uiSurface.ts` (fail-closed: si `grants` está presente y `grants.modules` está ausente, denegar por defecto o exigir lista explícita).
    - Bloquear por defecto módulos sensibles (p.ej. `secure_storage`, `auth_session`, `crypto`) salvo concesión explícita en `grants.modules` + `manifest.modules`.
    - En `handlePermissionPush` (`a2uiSurface.ts`), verificar `opts.validate?.grants?.permissions` antes de evaluar/solicitar el permiso del SO.
    - Añadir tests de regresión en `tests/unit/test-camera-and-microphone.test.ts` y `tests/unit/test-permissions-and-files.test.ts` comprobando rechazo fail-closed.

- [x] **SEC-02 · Cerrar IDOR / fuga de datos entre usuarios y tenants en `GET /poll` (TS, Go, Python) y `POST /serve` (Python)**
  - **Evidencia**:
    - `packages/sdui-server/src/gateway.ts:618-639`: `GET /poll?surfaceId=u:<tenant>:<victima>:<sid>` hace fallback a `store.getA2uiHistory(qSid)` sin validar `qSid`.
    - `server-sdks/go/gateway.go:626-639`: mismo fallback `g.a2uiHistory[sid]`.
    - `server-sdks/python/elur_sdui_server/gateway.py:470-486` y `548-563`: mismo fallback en `/poll` y también en `POST /serve` (sin `DOC_ID_RE`).
  - **Remediación**:
    - Validar estrictamente `surfaceId` y `doc` contra `DOC_ID_RE` (`/^[A-Za-z0-9_-]+$/`, rechazando `:`) en los 3 SDKs antes de consultar el store.
    - En `formatScopeKey` / `FormatScopeKey` / `format_scope_key`, rechazar o codificar `:` en `tenantId` y `userId` para impedir colisiones de clave.
    - Añadir tests cross-user en TS (`test-adr0242-production-pillars.test.ts`), Go (`session_scope_test.go`) y Python (`test_gateway.py`) intentando leer `u:acme:juan:home` desde la sesión de `maria` y sin auth.

- [x] **SEC-03 · Cerrar bypass de PoP (`require_action_pop`) en Python y bypass de Root Keys vacías en Python y Go**
  - **Evidencia**:
    - `server-sdks/python/elur_sdui_server/gateway.py:638-653` + `crypto.py:322-342`: un `sessionId` no registrado produce `sess_pub = ""`, y `if session_pub and sig.key != session_pub:` se salta la comprobación aceptando `clientSig.key` del atacante.
    - `server-sdks/python/elur_sdui_server/gateway.py:680,697` + `crypto.py:277,307`: si `root_public_key` no está configurado (`root_keys = []`), acepta keysets y epoch-resets autofirmados.
    - `server-sdks/go/gateway.go:928-935,969-976` + `crypto.go:391-402`: mismo fallo en Go cuando `RootPublicKey == ""`.
  - **Remediación**:
    - En Python `POST /action`: si `require_action_pop` está activo y `sid` no existe en `self._sessions`, devolver HTTP `401` inmediatamente; en `verify_signed_action` exigir `session_pub` no vacío.
    - En Python y Go `/admin/keyset` y `/admin/epoch-reset`: si `root_public_key` / `RootPublicKey` está vacío, rechazar fail-closed con HTTP `400`/`500` (igual que TS `gateway.ts:945,968`), y exigir `len(rootKeys) > 0` dentro de `verify_signed_keyset` / `verify_signed_epoch_reset`.
    - Añadir tests unitarios en `server-sdks/python/tests/test_gateway.py` y `server-sdks/go/crypto_test.go`.

- [x] **SEC-04 · Corregir `intersectGrants()` para `permissions` y cerrar bypass de revocación/tenant en `src/sdui/trust.ts`**
  - **Evidencia**:
    - `src/sdui/trust.ts:251-273`: `intersectGrants()` omite `permissions` — al atenuar grants, `permissions` se pierde (`undefined`) y abre todos los permisos del SO en `src/sdui/envelope.ts:563`.
    - `src/sdui/trust.ts:95-107,291-300`: si `sig.kid` se omite en una firma de una root key revocada por `kid` en `trust.revokedKids`, `matchRootKey` la acepta por `Object.values(roots)`.
    - `src/sdui/trust.ts:441-448`: en cadenas de delegación de profundidad >1, un token hijo puede alterar o borrar `tenant` respecto al padre si `ctx.tenant` es `undefined`.
  - **Remediación**:
    - Añadir intersección de `permissions` en `intersectGrants()` (fail-closed `[]` si uno de los lados restringe y el otro omite, o intersección exacta explícita consistente con `worklets`).
    - Evaluar también si `grants.permissions === undefined` cuando `opts.grants` está presente debe ser fail-closed (`[]`) como `worklets`.
    - En `resolveAnchorKey`, si `trust.rootKeys` es un mapa `Record<kid, key>`, resolver el `kid` correspondiente a la clave antes de aceptar y rechazar si ese `kid` está en `revoked`.
    - En `verifyTrustChain`, propagar y exigir coincidencia monotónica de `tenant` entre eslabón `i-1` y eslabón `i`.
    - Añadir tests en `tests/unit/test-sdui-trust.test.ts` y `tests/parity/sdui-trust.js`.

- [x] **SEC-05 · Corregir bypass de login por prototype lookup y Control Plane abierto en `examples/crud-ai/server.ts`**
  - **Evidencia**:
    - `examples/crud-ai/server.ts:288-303`: `users[body.username]` sin `Object.hasOwn` permite `{"username": "toString"}` sin `password` (`undefined === undefined`) y devuelve un JWT válido.
    - `examples/crud-ai/server.ts:223-230`: `createSduiGateway` sin `authToken` ni `publishPublishers` deja `/publish`, `/mcp`, `/actions`, `/admin/*` públicos.
    - `examples/crud-ai/server.ts:283`: `OPTIONS` responde `204` sin headers CORS.
    - `examples/crud-ai/server.ts:351`: `POST /api/upload` lee `await req.arrayBuffer()` sin límite de tamaño.
  - **Remediación**:
    - Validar `typeof body.username === "string" && typeof body.password === "string" && Object.hasOwn(users, body.username)` y comparación en tiempo constante.
    - Configurar `authToken` en el gateway del ejemplo (p.ej. `process.env.ELUR_PUBLISH_TOKEN ?? ...` documentado) y headers CORS en `OPTIONS` (restringidos a loopback por defecto).
    - Acotar el tamaño máximo de `/api/upload`.

---

## P1 — Vulnerabilidades altas y bugs críticos de servidores/runtime

### Seguridad alta

- [x] **SEC-06 · Autenticar y proteger contra sobrescritura `POST /session` en TS, Go y Python**
  - **Evidencia**: `packages/sdui-server/src/gateway.ts:592-611`, `server-sdks/go/gateway.go:507-529`, `server-sdks/python/elur_sdui_server/gateway.py:610-621`.
  - **Remediación**:
    - Invocar `resolveUser` cuando `requireUserAuth` / `authenticateUser` esté configurado y vincular `sessionId` al `(tenantId, userId)` propietario.
    - Rechazar con HTTP `409` cualquier intento de sobrescribir un `sessionId` ya registrado con una `devicePubKey` distinta (o exigir prueba de posesión de la clave anterior para rotar).

- [x] **SEC-07 · Bloquear override de `config.manifest` en `POST /publish` y autenticar `POST /rpc/agent`**
  - **Evidencia**: `packages/sdui-server/src/gateway.ts:385-388,464-466,1048,1062` (`pub.manifest` reemplaza `config.manifest`) y `1067-1088` (`POST /rpc/agent` sin auth ni PoP).
  - **Remediación**:
    - No permitir que el cuerpo de `POST /publish` amplíe ni sustituya `config.manifest` (como máximo intersección más restrictiva, o ignorar `pub.manifest` cuando `config.manifest` existe).
    - Exigir `resolveUser` (y PoP cuando `requireActionPop: true`) en `POST /rpc/agent`, aislando además notificaciones SSE por scope de usuario.

- [x] **SEC-08 · Corregir anti-rollback multi-frame en `verifyA2uiFrames` y scoping de `seqStore` en `fetchServed`**
  - **Evidencia**: `src/sdui/client.ts:321-339` (`who` no incluye `docId`) y `src/sdui/client.ts:496-500,654-665` (solo valida `last.seq <= floor` en vez de `first.seq <= floor` y no verifica que todos los frames del lote compartan `surfaceId`).
  - **Remediación**:
    - Incluir `docId` en la clave de `SeqStore` en `fetchServed` (`sdui:<docId>` o `sdui:<docId>:<who>` sin permitir reseteo al cambiar de firmante dentro del mismo doc).
    - En `verifyA2uiFrames`: exigir mismo `surfaceId` para todo el lote y comprobar `first.seq <= floor` (rechazando cualquier frame del lote con `seq <= floor`).

- [x] **SEC-09 · Endurecer verificación RFC 9421 en TS, Go y Python**
  - **Evidencia**: `src/sdui/signer.ts:212-228`, `server-sdks/go/crypto.go:558-595`, `server-sdks/python/elur_sdui_server/crypto.py:422-452`.
  - **Remediación**:
    - Hacer obligatorio `created` (y rechazar firmas sin `created` o con `expires` vencido / demasiado largo).
    - Cubrir `@query` (o la ruta completa con query string) y recomendar/soportar `@authority` + protección anti-replay (`nonce` o cache de firma durante la ventana `maxAgeSec`) para impedir reenvío de `GET /actions` como `GET /actions?clear=1`.

- [x] **SEC-10 · Sanitizar argumentos en `secure-storage` (Linux/Windows), validar esquema en `ElurAuthSessionModule` y bloquear CRLF en `realtime` Windows**
  - **Evidencia**:
    - `packages/secure-storage/linux/elur_secure_storage_module.cpp:50-59` (`secret-tool` sin `--`).
    - `packages/secure-storage/windows/elur_secure_storage_module_win.cpp:25-28,97-109` (wildcards `*`/`?` en `CredEnumerateW` y colisiones por `:`).
    - `targets/android/app/src/main/java/com/elur/universal/ElurAuthSessionModule.kt:41-49` (acepta cualquier esquema URI en `ACTION_VIEW`).
    - `targets/windows/src/elur_realtime_module_win.cpp:161-165` (inyección CRLF en `Last-Event-ID`).
  - **Remediación**:
    - Validar `namespace`/`key` (rechazar `\0`, `*`, `?`, `:`, prefijo `-` o usar codificación segura + `--` en `secret-tool`).
    - En `ElurAuthSessionModule.kt`: restringir `url` estrictamente a `https://` (y `http://localhost` / `http://10.0.2.2` solo en debug).
    - En `elur_realtime_module_win.cpp`: rechazar `\r` y `\n` en `lastId` (y en cualquier header futuro).

- [x] **SEC-11 · Archivos temporales seguros en Linux `camera`/`microphone` y guard SSRF en módulos `realtime`**
  - **Evidencia**:
    - `packages/camera/linux/elur_camera_module.cpp:250-255` y `packages/microphone/linux/elur_microphone_module.cpp:123-126,202-204` (`/tmp/elur-*` predecible, world-readable, nunca borrado).
    - `ElurRealtimeModule.kt`, `elur_realtime_module.cpp`, `elur_realtime_module_win.cpp`: sin bloqueo de IPs privadas, sin allowlist `allow` y sin soporte de headers `Authorization` (lo que obliga a enviar JWT en query).
  - **Remediación**:
    - Crear archivos temporales en `g_get_user_runtime_dir()` o `g_get_user_cache_dir()` con `mkstemp` / `O_CREAT | O_EXCL` y modo `0600`, con política de limpieza al cerrar sesión o tras devolver `base64`.
    - Aplicar la misma política de egreso (`allow`, `allowPrivate`, re-chequeo de redirects) de `ElurHttpModule` a los 3 módulos `realtime` y soportar cabecera `Authorization` para evitar `?access_token=` en nativo.

- [x] **SEC-12 · Corregir defaults inseguros en scaffolds, JWT, `AndroidManifest.xml` y redirects HTTP**
  - **Evidencia**:
    - `cli/create-server-templates.mjs:391,501`: `corsOrigins: "*"` cuando `host === "0.0.0.0"` en TS/JS.
    - `packages/sdui-server/src/auth.ts:123-127,169-188`: `allowQueryToken: true` por defecto en todo el Data Plane y aceptación de JWT sin `exp`.
    - `targets/android/app/src/main/AndroidManifest.xml:24` y `packages/android/template/.../AndroidManifest.xml:24`: `android:allowBackup="true"` sin excluir `elur_secure_storage`.
    - `targets/android/app/src/main/java/com/elur/universal/ElurHttpModule.kt:124-166`: reenvía `Authorization`/`Cookie` a otros orígenes en redirects 30x.
  - **Remediación**:
    - Quitar `host === "0.0.0.0"` del wildcard CORS en `cli/create-server-templates.mjs`.
    - En `auth.ts`: restringir `allowQueryToken` solo a `/stream` (o default `false` opt-in) y exigir `typeof claims.exp === "number"` (opt-out explícito si se desea sin caducidad).
    - Añadir `android:dataExtractionRules` / `android:fullBackupContent` excluyendo `elur_secure_storage.xml` (o `allowBackup="false"`).
    - En `ElurHttpModule.kt`: eliminar `Authorization` y `Cookie` si cambia el origin (`scheme + host + port`) tras un 30x.

### Bugs críticos de servidores y runtime

- [x] **BUG-01 · Corregir data race fatal en Go `handleAction` y concurrencia en Go `FileStore`**
  - **Evidencia**: `server-sdks/go/gateway.go:822-847` (lee `g.knownHashes`/`g.seenNonces` tras `g.mu.RUnlock()` → crash `concurrent map read and map write`) y `server-sdks/go/store_sql.go:50-90` (`FileStore` sin mutex y `.tmp` compartido).
  - **Remediación**: mantener el lock o copiar los checks bajo lock (preferiblemente comprobar y registrar `nonce`/`actionSeq` atómicamente bajo `g.mu.Lock()`); añadir `sync.Mutex` y `os.CreateTemp` en `FileStore`. Verificar con `go test -race ./...` en CI.

- [x] **BUG-02 · Hacer que `verifyExpected` en `@elurjs/sdui-server` consulte `store.getKeyset()`**
  - **Evidencia**: `packages/sdui-server/src/gateway.ts:333-336` ignora las claves rotadas guardadas por `POST /admin/keyset`.
  - **Remediación**: validar firmas contra claves activas no revocadas y dentro de `notBefore..notAfter` del `SignedKeyset` vigente (con fallback a `expectedPub`).

- [x] **BUG-03 · Persistir `scopedLiveItems` en `SduiServerStore` y acotar crecimiento en memoria**
  - **Evidencia**: `packages/sdui-server/src/gateway.ts:197,415-419,546-550` (solo en `Map` RAM; se pierde en reinicios/clusters y crece sin límite; mismo patrón en Go y Python).
  - **Remediación**: añadir `getScopedLiveItem(scopeKey)` / `setScopedLiveItem(scopeKey, item)` a `SduiServerStore` (implementado en `Memory`, `SQLite`, `Postgres`, `Redis`) y separar/evictar cachés en memoria.

- [x] **BUG-04 · Proteger `decodeURIComponent` en `readCookie` y compatibilidad edge en `packages/sdui-server/src/auth.ts`**
  - **Evidencia**: `packages/sdui-server/src/auth.ts:5-8,154-163` (`URIError` no capturado en cookies malformadas; import estático `node:crypto` rompe Workers sin `nodejs_compat`).
  - **Remediación**: envolver `decodeURIComponent` en `try/catch`, recortar comillas RFC 6265 y usar `globalThis.crypto.subtle` sin import estático obligatorio de `node:crypto`.

- [x] **BUG-05 · Unificar herramientas entre MCP stdio (`cli/sdui.mjs`) y MCP Streamable HTTP (`packages/sdui-server`)**
  - **Evidencia**: `cli/sdui.mjs:1963-2129` carece de `a2ui_call_renderer` y `a2ui_request_permission`; `packages/sdui-server/src/gateway.ts:1219-1232` carece de `sdui_lower` y `sdui_render`.
  - **Remediación**: alinear el catálogo de herramientas MCP en ambos transportes y añadir test de paridad stdio ↔ HTTP.

- [x] **BUG-06 · Corregir `decodeBase64` en `@elurjs/camera` y `@elurjs/microphone` para QuickJS/Hermes**
  - **Evidencia**: `packages/camera/src/index.ts:196-206` y `packages/microphone/src/index.ts:238-248` devuelven `Uint8Array(0)` en QuickJS/Hermes porque dependen de `atob`/`Buffer`.
  - **Remediación**: reutilizar el decodificador puro JS de `packages/files/src/index.ts:75-94` (o exponer una utilidad compartida DOM-free en `@elurjs/universal`).

---

## P2 — Hardening (DoS / Criptografía / FFI) y bugs por plataforma

### Hardening (DoS, Criptografía y FFI)

- [x] **SEC-13 · Aplicar lectura streaming acotada antes de bufferear cuerpos HTTP/archivos en RAM**
  - **Evidencia**:
    - `packages/sdui-server/src/gateway.ts:310-331` (`req.text()` antes de comprobar `limit`) y `1661-1666` (`toNodeHandler` sin límite al acumular chunks).
    - `server-sdks/python/elur_sdui_server/gateway.py:901-918` (`int(cl)` sin `try/except` ni check `< 0`, y revisar límite en ASGI).
    - `targets/android/app/src/main/java/com/elur/universal/ElurHttpModule.kt:170` (`s.readBytes()` antes de validar `MAX_BODY`).
    - `packages/files/android/src/main/java/com/elurjs/files/ElurFilesModule.kt:132` y `packages/camera/android/src/main/java/com/elurjs/camera/ElurCameraModule.kt:151` (`inp.readBytes()` antes de validar `maxBytes`).
  - **Remediación**: leer por bloques acotados a `limit + 1` bytes y abortar inmediatamente al superar el tope.

- [x] **SEC-14 · Acotar expansión de pistas CSS Grid y blindar FFI Rust (`layout-taffy`)**
  - **Evidencia**: `native/layout-taffy/src/grid_parse.rs:195` (acepta `repeat(65535, ...)` sin límite), `native/layout-taffy/src/lib.rs:94,550-937` (sin `catch_unwind` en `extern "C"` y cast `bytes.len() as i32` sin comprobar `i32::MAX`).
  - **Remediación**: poner cota razonable a `repeat(N, ...)` (p.ej. `<= 256` o `<= 1000` pistas totales por grid), envolver puntos de entrada C-ABI en `std::panic::catch_unwind` y validar `i32::try_from(bytes.len())`.

- [x] **SEC-15 · Corregir evicción de `nonces`/`frameHashes` y atomicidad en `stores.ts`**
  - **Evidencia**: `packages/sdui-server/src/store.ts:137-144` (`.clear()` total en memoria), `packages/sdui-server/src/stores.ts:56-96` (nonces sin TTL + read-modify-write no atómico en `pushAction`/`addKnownFrameHash`), Go `seenNonces` y Python `_actions`/`_seen_nonces`/`_known_hashes` sin límite.
  - **Remediación**: usar evicción FIFO/LRU por ventana temporal (TTL > `maxSkewMs`) en los 3 SDKs y operaciones atómicas (transacciones SQL / listas Redis) en `stores.ts`.

- [x] **SEC-16 · Alinear implementación o nomenclatura de HPKE (`packages/sdui-server/src/hpke.ts` y `elur_crypto_module.cpp`)**
  - **Evidencia**: `packages/sdui-server/src/hpke.ts:41-77` y `targets/linux/src/elur_crypto_module.cpp:362-377` anuncian "RFC 9180 HPKE" pero implementan un ECIES propio (`HKDF-SHA256` + `extraSalt` de 4 bytes XOR). Además `RAND_bytes` en `elur_crypto_module.cpp:372` no verifica retorno `== 1`.
  - **Remediación**: o implementar la secuencia real RFC 9180 (`LabeledExtract`/`LabeledExpand`/`KeySchedule` verificada contra los vectores oficiales RFC 9180 Apéndice A), o renombrarlo honestamente como esquema propio `elur-ecies-x25519-v1` en código, specs y ADRs. Verificar siempre `RAND_bytes(...) == 1`.

- [x] **SEC-17 · Validar nombres de permisos Android contra regex estricta en `src/native/hostArtifacts.ts`**
  - **Evidencia**: `src/native/hostArtifacts.ts:80-85,152-159` acepta cualquier string que comience por `"android.permission."` sin escapar ni restringir caracteres XML.
  - **Remediación**: exigir `/^android\.permission\.[A-Z0-9_]+$/` (o `/^[A-Za-z0-9._]+$/`) y escapar comentarios XML.

### Bugs de Android

- [x] **BUG-07 · Invocar `ElurAuthSessionModule.cancelPendingIfResumed()` en `MainActivity.onResume()`**
  - **Evidencia**: `targets/android/app/src/main/java/com/elur/universal/MainActivity.kt:831-834` no llama a `cancelPendingIfResumed()`, dejando colgada la promesa de `openAuthSession()` cuando el usuario cancela Custom Tabs.
  - **Remediación**: llamar `ElurAuthSessionModule.cancelPendingIfResumed()` en `onResume()` (verificando el orden `onNewIntent` → `onResume` para no cancelar callbacks exitosos).

- [x] **BUG-08 · Corregir chequeo case-insensitive de `Content-Type` en `ElurHttpModule.kt`**
  - **Evidencia**: `targets/android/app/src/main/java/com/elur/universal/ElurHttpModule.kt:136` busca `"content-type"` exacto y pisa `"Content-Type": "multipart/form-data; ..."`.
  - **Remediación**: comprobar `headers.keys().asSequence().any { it.equals("content-type", ignoreCase = true) }`.

- [~] **BUG-09 · Corregir captura de cámara real (`EXTRA_OUTPUT`) y reporte de `ActivityNotFoundException` en `ElurCameraModule.kt` / `ElurFilesModule.kt`** *(corregido `onError` en `ElurActivityResultGate` + lectura acotada anti-OOM en `captureVideo`/`ElurFilesModule`; pendiente `FileProvider` + `EXTRA_OUTPUT` full-res para fotos)*
  - **Evidencia**: `ElurCameraModule.kt:72-108`, `ElurFilesModule.kt:56-81`, `ElurActivityResultGate.kt:20-30` (solo devuelve thumbnail `extras["data"]` y `ActivityNotFoundException` queda silenciada como `canceled: true`).
  - **Remediación**: usar `FileProvider` + `MediaStore.EXTRA_OUTPUT` para foto a resolución completa (escalando según `maxDimension`) y propagar callback de error en `ElurActivityResultGate.launch` para distinguir `unavailable` de `canceled`.

- [x] **BUG-10 · Corregir promesa colgada, thread-safety y limpieza de recursos en `ElurMicrophoneModule.kt`**
  - **Evidencia**: `packages/microphone/android/src/main/java/com/elurjs/microphone/ElurMicrophoneModule.kt:45-96,123-137,173-198` (interrumpir `record` con `stop`/`start` deja sin resolver `reply`; `recorder` sin `@Volatile`/lock; sin release al destruir Activity; archivos `elur-mic-*.m4a` acumulados en `cacheDir`).
  - **Remediación**: guardar el `reply` pendiente de `record` y liquidarlo al cancelar/detener, sincronizar estado de `recorder`, liberar en `onSessionEnd()` y purgar archivos temporales antiguos.

- [x] **BUG-11 · Corregir detección de `permanently_denied` en `ElurPermissionsModule.kt`**
  - **Evidencia**: `packages/permissions/android/src/main/java/com/elurjs/permissions/ElurPermissionsModule.kt:110-120` escribe `askedBefore = true` antes de completar la respuesta del usuario.
  - **Remediación**: marcar `askedBefore = true` únicamente dentro del callback de `ElurPermissionGate.ensure(...)` cuando llega el resultado real del diálogo.

- [x] **BUG-12 · Evitar colisión de claves `ns::key` y reportar `hardwareBacked` real en `ElurSecureStorageModule.kt`**
  - **Evidencia**: `packages/secure-storage/android/src/main/java/com/elurjs/securestorage/ElurSecureStorageModule.kt:85,90,115` (`ns = "a"`, `key = "b::c"` colisiona con `ns = "a::b"`, `key = "c"`, y `clear("a")` borra `"a::b"`; `hardwareBacked` solo comprueba `SDK_INT >= M`).
  - **Remediación**: codificar `ns` (p.ej. base64url o `length:ns:key`) y consultar `KeyInfo.isInsideSecureHardware()` / `securityLevel`.

### Bugs de Linux

- [x] **BUG-13 · Corregir `FD_SET` UB, leaks `mmap`, bounds check y `maxDimension` en `elur_camera_module.cpp`**
  - **Evidencia**: `packages/camera/linux/elur_camera_module.cpp:152-205,242-275`.
  - **Remediación**: reemplazar `select`/`FD_SET` por `poll()`, liberar `munmap` con RAII en cualquier fallo, validar `b.index < bufs.size()`, aceptar el último frame válido si falla el intento 5, respetar `maxDimension` y cancelar/sincronizar el hilo worker antes de destruir el módulo.

- [x] **BUG-14 · Corregir `record` con `pw-record` y `waitpid` bloqueante en `elur_microphone_module.cpp`**
  - **Evidencia**: `packages/microphone/linux/elur_microphone_module.cpp:173-178,201-230` (`record` hardcodea `arecord` aunque `findAudioRecorder()` devuelva `pw-record`; `stop` bloquea GTK main loop con `waitpid`).
  - **Remediación**: soportar `pw-record` con timeout/SIGINT en `record` y ejecutar el cierre de `stop` de forma no bloqueante (con fallback `SIGKILL` si no responde).

- [x] **BUG-15 · Corregir `elur_secure_storage_module.cpp` (fallback inexistente, `write()` parcial, bloqueo GTK y `hardwareBacked`)**
  - **Evidencia**: `packages/secure-storage/linux/elur_secure_storage_module.cpp:69-76,118-144`.
  - **Remediación**: implementar el fallback cifrado/0600 o declarar explícitamente `"unavailable"` en `info` (y `hardwareBacked: false`), hacer bucle completo en `write()` manejando `EINTR`, y mover `secret-tool` a hilo worker o `libsecret` async para no congelar GTK si el keyring pide desbloqueo.

- [x] **BUG-16 · Corregir Use-After-Free en cierre de `elur_realtime_module.cpp` (Linux) y `elur_realtime_module_win.cpp` (Windows)**
  - **Evidencia**: `targets/linux/src/elur_realtime_module.cpp:145-190` (`onSent`/`onLine` disparados tras destruir `ElurRealtimeModule`) y `targets/windows/src/elur_realtime_module_win.cpp:66-68` (`std::thread([this, ...]).detach()`).
  - **Remediación**: usar estado compartido con `std::shared_ptr` / token de vida cancelable (`alive` flag o `std::weak_ptr`) para que ningún callback/hilo toque `this` tras destrucción.

- [x] **BUG-17 · Mejorar `elur_files_module.cpp` y `elur_permissions_module.cpp` en Linux**
  - **Evidencia**: `packages/files/linux/elur_files_module.cpp` ignora `accept`/`source` y `guessMime` es sensible a mayúsculas/incompleto; `packages/permissions/linux/elur_permissions_module.cpp:16-19` devuelve `"granted"` siempre aunque falte dispositivo o permiso Flatpak.
  - **Remediación**: pasar `--file-filter` a `zenity`, normalizar extensiones a minúsculas y reportar estado honesto en Linux (comprobando dispositivo / portal cuando aplique).

### Bugs de Windows y Web

- [x] **BUG-18 · Corregir bindings Windows de `camera`, `microphone`, `files`, `secure-storage` y `permissions`**
  - **Evidencia**:
    - `packages/camera/windows/elur_camera_module_win.cpp:24-32`: `isAvailable` devuelve `true` aunque `capturePhoto`/`captureVideo` siempre devuelven `unavailable`.
    - `packages/microphone/windows/elur_microphone_module_win.cpp:49-79`: `stop` ignora `includeBase64`/`maxBytes`, usa `std::ifstream(utf8)` (roto con rutas no-ASCII en MSVC) y no cierra `elur_mic` en destructor.
    - `packages/files/windows/elur_files_module_win.cpp:73-98`: falta `OFN_NOCHANGEDIR`, corre síncrono en hilo principal, ignora `accept`, hardcodea `application/octet-stream` y duplica `\\` en raíz (`C:\\foo`).
    - `packages/secure-storage/windows/elur_secure_storage_module_win.cpp:60-80`: límite 2560 B de `CredWriteW` (considerar chunking o archivo DPAPI `CryptProtectData`) y UB `std::string(nullptr, 0)` con valores vacíos.
    - `packages/permissions/windows/elur_permissions_module_win.cpp:29-51`: leer también `NonPackaged` para apps Win32 unpackaged y no hacer fail-open cuando la clave falta.

- [x] **BUG-19 · Corregir bugs Web en `@elurjs/camera` (`web.ts`) y `@elurjs/microphone` (`web.ts`)**
  - **Evidencia**: `packages/camera/src/web.ts:194-201` y `packages/microphone/src/web.ts:20-26,61` (concatenación O(N²) byte a byte para Base64, `URL.createObjectURL` nunca revocado, `captureVideoWeb` ignora `maxBytes`).
  - **Remediación**: codificar Base64 por chunks (p.ej. `8192` bytes con `String.fromCharCode.apply`), respetar `maxBytes` en `captureVideoWeb` y documentar/gestionar revocación de Object URLs.

- [x] **BUG-20 · Corregir `parseAuthCallback` y parseo de errores no-JSON en `src/auth/oauth.ts`**
  - **Evidencia**: `src/auth/oauth.ts:107-131,195,230,326` (`parseAuthCallback` no valida `redirectUri`, `res.json()` falla con `SyntaxError` ante errores HTML 502/503 del IdP, `runOAuthPkceFlow` persiste `tokens.raw` entero).
  - **Remediación**: añadir validación opcional de `expectedRedirectUri`, leer texto y parsear JSON de forma segura con fallback de error HTTP, y acotar qué campos se persisten en `storage`.

---

## P3 — Documentación, ADRs, specs, sincronización y limpieza

### Documentación y ADRs faltantes

- [x] **DOC-01 · Completar `CHANGELOG.md` para las versiones `0.5.5`, `0.5.6`, `0.5.7`, `0.5.8` y `0.5.9`** *(y `0.5.10`)*
  - **Archivo**: `framework/CHANGELOG.md` (actualmente se detiene en `0.5.4`).
  - Documentar `@elurjs/camera`, `@elurjs/microphone`, `files` camera capture, `action.module`, `a2ui.module`, V4L2 nativo en Linux, fixes Android `resolveActivity`, fix circular `registerWebModule`, barrels `index.web.ts` y alineación lockstep `0.5.9`.

- [x] **DOC-02 · Redactar ADR formal para `0.5.4–0.5.9` (`ADR-0243`)**
  - **Archivo nuevo**: `framework/docs/adr/0243-*.md` + entrada en `framework/docs/adr/README.md` + `bun run gen:doc-data && bun cli/check-doc-sync.mjs --write`.
  - Formalizar: `elur.app.json permissions: [...]`, `@elurjs/camera`, `@elurjs/microphone`, contrato y modelo de seguridad de `action.module` (con la remediación `SEC-01`).

- [x] **DOC-03 · Actualizar `framework/docs/ESTADO.md` desde `0.4.4` hasta `0.5.9`** *(actualizado a `0.5.10`)*
  - Incorporar `ADR-0242` (sesiones multi-usuario, JWT, `@elurjs/secure-storage`, OAuth PKCE, mutaciones A2UI, multipart, `useQuery`/`useMutation`, `swipeActions`, caché en disco, `dev-workspace`, `examples/crud-ai`), motor declarativo de permisos (`0.5.1`), paridad MCP HTTP (`0.5.2`), permisos en `elur.app.json` (`0.5.4`) y plugins `camera`/`microphone` + `action.module` (`0.5.5–0.5.9`).

- [x] **DOC-04 · Actualizar `framework/SECURITY.md`**
  - Subir versión soportada de `0.3.x` → `0.5.x`.
  - Añadir a *Scope*: `server-sdks/python`, Auth JWT / sesiones multi-usuario Data Plane, `@elurjs/secure-storage`, `@elurjs/permissions`, `@elurjs/files`, `@elurjs/camera`, `@elurjs/microphone`, OAuth PKCE y `action.module`.
  - Sustituir referencia obsoleta a `Yoga` por `Taffy 0.14`.

- [x] **DOC-05 · Actualizar `framework/docs/SDUI-ARQUITECTURA.md`**
  - Actualizar de `0.3.x` → `0.5.x`: incluir SDK Python, aislamiento multi-usuario `(tenantId, userId, surfaceId)` + JWT, mutaciones declarativas A2UI con rollback optimista, permisos declarativos + `onMount`/`onFocus`/`requestPermission`, y `action.module` (con su modelo de grants).

- [x] **DOC-06 · Actualizar `framework/docs/PROPUESTA-SDUI-A2UI-ESTANDAR-IA.md`**
  - Actualizar encabezado (ya formalizada en ADRs `0227–0238`), marcar `[x]` los ítems completados de Fase 3 y Fase 4 (líneas 63–79) o indicar explícitamente su estado final, y corregir menciones residuales a `Yoga`.

- [x] **DOC-07 · Actualizar `framework/docs/skills/elur-sdui-mcp/SKILL.md`**
  - Actualizar versión `0.4.x` / `0.3.x` → `0.5.x`.
  - Documentar las herramientas `a2ui_request_permission` y `a2ui_call_renderer` (una vez unificadas con `BUG-05`), `action.mutation`, `action.requiresPermission`, `action.permission`, `action.module` y los hooks `createSurface.onMount` / `onFocus`.

- [x] **DOC-08 · Actualizar `framework/README.md`, `framework/docs/INSTALACION-Y-DEV.md` y `framework/cli/commands.mjs`**
  - Añadir `@elurjs/camera`, `@elurjs/microphone`, `action.module` y `elur.app.json permissions: [...]` en `README.md` e `INSTALACION-Y-DEV.md`.
  - En `cli/commands.mjs:81,130-132`: reemplazar "Yoga vendored" por "Taffy 0.14" y "9 tools SDUI+A2UI" por el listado/conteo actual.

- [x] **DOC-09 · Actualizar `framework/spec/SDUI-GATEWAY-SPEC.md` y `framework/spec/gateway.openapi.yaml`**
  - Documentar los endpoints ya existentes en producción: `/rpc/agent`, `/rpc/response`, `/interop/ag-ui`, `/.well-known/agent.json`, `/metrics`, `/mcp`.
  - Especificar la autenticación de usuario en el Data Plane (`Authorization`, cookie, aislamiento `(tenantId, userId, surfaceId)`).
  - Alinear la tabla de tiers `GW-T3` con los 8 checks reales verificados por `cli/tck-server.mjs` y `spec/elur-sdui-spec/CONFORMANCE.md`.

- [x] **DOC-10 · Crear `README.md` en todos los paquetes de plugins (`packages/*`)**
  - Añadir `README.md` conciso (instalación, API, permisos requeridos, soporte por plataforma y ejemplo) en:
    - `packages/camera/README.md`
    - `packages/microphone/README.md`
    - `packages/files/README.md`
    - `packages/permissions/README.md`
    - `packages/secure-storage/README.md`
    - `packages/location/README.md`
    - `packages/i18n/README.md`
    - `packages/kv/README.md`

- [x] **DOC-11 · Excluir `docs/AUDITORIA-*.md` del tarball npm en `framework/package.json`**
  - Cambiar `"!docs/AUDITORIA-STATE-OF-THE-ART-2026-11.md"` por `"!docs/AUDITORIA-*.md"` en `"files"` de `framework/package.json` para que este checklist tampoco se empaquete en npm.

### Sincronización de versiones, paridad y limpieza

- [x] **OPS-01 · Alinear versión de Python SDK y `peerDependencies` de plugins a `0.5.9` (y automatizarlo en `sync-platform-packages.mjs`)** *(alineados a `0.5.10`)*
  - Actualizar `server-sdks/python/pyproject.toml` y `server-sdks/python/elur_sdui_server/gateway.py:728,844` de `0.5.4` → `0.5.9`.
  - Alinear `peerDependencies["@elurjs/universal"]` en `packages/{camera,microphone,files,permissions,secure-storage}/package.json`.
  - Revisar `cli/sync-platform-packages.mjs` para que el template publicado en `packages/android/template/app/src/main/AndroidManifest.xml` no arrastre los permisos dev del monorepo (`ACCESS_COARSE_LOCATION`, `CAMERA`, `RECORD_AUDIO`) ni `android:scheme="natprobe"`.

- [x] **OPS-02 · Añadir lanes de paridad QuickJS-ng + Hermes para el código DOM-free de `0.5.x` (Regla 3 de `AGENTS.md`)** *(añadida `tests/parity/sdui-audit-05x.js`)*
  - Crear tests en `tests/parity/` (y añadir sus bundles a `gen:all` si aplica) para:
    - `src/auth/oauth.ts` (`generatePkcePair`, `buildAuthorizationUrl`, `parseAuthCallback`)
    - `src/data/index.ts` (`QueryClient`, `useQuery`, `useMutation`)
    - `src/sdui/permissions.ts` + `action.module` + mutaciones A2UI (`a2uiSurface`)
    - `capturedPhotoToElurFile` / `recordedAudioToElurFile` / `pickedFileToElurFile` (evita regresiones tipo `atob`/`Buffer`).

- [x] **OPS-03 · Verificar CI con `go test -race ./...` y pruebas de concurrencia/seguridad en los 3 SDKs** *(confirmado `go test -race -v ./...` en `sdui-standard.yml` y corregido nombre de `test-sdui-hardening.test.ts`)*
  - Confirmar que `.github/workflows/sdui-standard.yml` corre `go test -race ./...` (detectaría automáticamente `BUG-01`) y las nuevas pruebas de seguridad (`SEC-01`..`SEC-09`).

- [~] **OPS-04 · Limpiar archivos temporales sin rastrear en el repositorio** *(`benchmarks/**/.gradle/` añadido a `.gitignore`; borrado manual de `shot-web.tmp.mjs` y `\"` pendiente de confirmación explícita del usuario)*
  - Eliminar (previa revisión) en `framework/`: `shot-web.tmp.mjs` y las carpetas `.gradle/` bajo `benchmarks/android-pulsefeed-1000/{flutter,react-native}/android/app/` (añadiéndolas a `.gitignore`).
  - Eliminar el archivo vacío accidental `\"` en la raíz `/home/deiver/Documents/Projects/javascript/elur/elur-universal/`.

---

## Gate de cierre final

- [x] `bun run typecheck` verde
- [x] `bun run test -- --maxWorkers=2` verde (suites recientes + `test-audit-2026-12-07-fixes.test.ts`)
- [x] `bun run test:parity` verde (QuickJS-ng + Hermes, incluyendo `sdui-audit-05x.js`)
- [x] `pytest` en `server-sdks/python` verde (con tests de `SEC-02`, `SEC-03`, `SEC-06`, `SEC-09`)
- [ ] `go test -race ./...` en `server-sdks/go` verde *(pendiente de CI `sdui-standard.yml` — `go` no instalado en esta máquina local)*
- [x] `cargo test` en `native/layout-taffy` verde (con test de límite de `repeat()` en `grid_parse`)
- [x] `bun run gen:doc-data && bun run check:doc-sync && bun run check:catalog-sync && bun cli/check-bench-json.mjs` verdes
- [x] `npm pack --dry-run` limpio (sin `docs/AUDITORIA-*.md` ni archivos temporales)
