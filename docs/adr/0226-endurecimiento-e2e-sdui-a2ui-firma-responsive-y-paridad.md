# ADR-0226 — Cierre E2E SDUI/A2UI: firma Ed25519 del canal A2UI, transparencia `display:contents` en condicionales, botones compuestos multiplataforma, anti-regresión de época y endurecimiento de validación

Fecha: 2026-11-27 · Estado: aceptado

## Contexto

La validación E2E contra los paquetes publicados `0.2.5` con agentes MCP reales en dos dominios distintos (reproductor musical responsive en SDUI y dashboard meteorológico interactivo en A2UI v1.0) sobre Web, Android y Linux expuso brechas de seguridad, layout, paridad de widgets, recuperación de canal y validación:

1. **Seguridad (S1)**: El canal SDUI firmaba con Ed25519 (`sig`, `kid`, `seq` monótono), pero el canal A2UI (`POST /publish`, `GET /poll`, `GET /stream`, `a2ui_publish` y el shell consumidor) viajaba sin firma ni `seq`. Además, un cliente en polling que saltara más de una revisión perdía parches O(1) intermedios.
2. **Layout de wrappers condicionales (F1)**: `when` (con `else`) y `switch` bajaban a un `<column>` sintético sin `display:"contents"`. En Web/hosts reales esa caja intermedia rompía `flex:1` y la dirección flex del padre (colapsando ramas root a `0px` de alto), mientras `yoga_oracle` forzaba el tamaño del viewport sobre ese wrapper y ocultaba el fallo.
3. **Botones con hijos compuestos (F2) y recorte de imágenes en Android (D4)**: Windows ya distinguía hijos `text` absorbidos como label de hijos compuestos (`Row`/`Column`) posicionados por Yoga dentro del `Button`, pero Android y Linux absorbían cualquier hijo como label (dejando el botón vacío en Android y solapado en Linux). En Android, `ImageView` pintaba su bitmap por encima del `ElurBoxDrawable` sin recortar esquinas con `borderRadius`.
4. **Recuperación ante reinicio/regresión del gateway y colisión de puertos (F3, D5)**: `GET /poll?since=N` respondía `changed:false` cuando el gateway reiniciaba con `rev < since` o nueva época, dejando congelados a los clientes nativos. Si otro proyecto ocupaba `:8471`, `elur sdui gateway` saltaba silenciosamente a `:8472` mientras clientes y MCP seguían apuntando a `:8471`.
5. **Puentes del shell y runtime SDUI/A2UI (F4, F5, F6)**: `IntentContext` carecía de receptor fallback `onEmit` para acciones declarativas del documento; `mountA2uiSurface.apply` exigía repetir `surfaceId` en parches locales (`vw`/`vh`); y el scaffold `--template sdui` no cableaba `viewport` (`vw`/`vh`) ni verificaba firmas A2UI.
6. **Validación, expresiones, tema A2UI e inspección (V1–V6, D1, D2)**:
   - `POST /action` aceptaba payloads arbitrarios sin esquema.
   - `props.text` y claves `style` en kebab-case o fuera del vocabulario pasaban sin diagnóstico en `validateEnvelope`.
   - Mensajes A2UI rechazados (p. ej. `updateDataModel` sin `value` en v1.0) se publicaban igualmente en el gateway y consumían `rev`.
   - `Expr` `get` solo admitía claves/índices literales, impidiendo indexar colecciones con expresiones dinámicas (`{ref:"idx"}`).
   - A2UI carecía de tokens de tema declarativos compatibles con v1.0 (`createSurface.metadata.theme`, conservando el rechazo con warning de `createSurface.theme` de ADR-0222).
   - `a2ui_inspect` era puramente stateless y fallaba al inspeccionar deltas `updateDataModel`/`updateComponents` contra superficies ya publicadas.
   - `sdui.oracle.unmeasured` disparaba falsos positivos en cascada de `sdui.layout.zero-size` y `sdui.a11y.touch-target`.

## Decisión

1. **Firma Ed25519 y frames monótonos en A2UI (`src/sdui/sign.ts`, `src/sdui/client.ts`, `cli/sdui.mjs`)**:
   - Se introduce `SignedA2uiFrame` (`{ a2ui: 1, surfaceId, append, messages, seq?, notAfter?, sig? }`), `a2uiSigPayload` sobre `canonicalJson` determinista y `verifyA2uiFrame(frame, verify, policy)` DOM-free (verifica `sig`, `trustedSigners`, `notAfter` y piso `seq`/`SeqStore`, simétrico a `fetchServed`).
   - `a2ui_publish` firma cada frame con `keys/app.key` y `seq` sincronizado con `seqFloor` del gateway.
   - El gateway con `--require-sig` exige y verifica la firma de cada frame A2UI contra `--pubkey` y hace cumplir `seq >= seqFloor` (`409 sdui.env.rollback`).
   - El historial por superficie conserva los frames firmados desde el último `append:false`; `/poll?since=S` entrega `frames` con todas las revisiones `> S` (o la secuencia completa desde el último `append:false` en arranque en frío/regresión), preservando cada firma original sin requerir clave privada en el gateway y evitando pérdida de parches O(1) intermedios.
2. **Propagación de `flex` en wrappers `when`/`switch` y llenado de raíz (`src/sdui/lower.ts`, `cli/create-app.mjs`)**:
   - El wrapper `<column>` emitido por `when` (con `else`) y `switch` preserva el `style` propio del wrapper si se declara y, cuando no fija `flex`/`flexGrow`/`height`, propaga reactivamente el `flex`/`flexGrow` de la rama activa (sin alterar `display` del wrapper), evitando que ramas con `flex:1` (`flexBasis:0`) colapsen a `0px` en cualquier nivel del árbol.
   - El shell consumidor aplica `flex:1` por defecto al `document.root` cuando este no fija `flex`/`flexGrow`/`height`, alineando el contenedor vivo con `SCREEN_ROOT_DEFAULTS` y con `yoga_oracle`.
3. **Paridad de `<button>` compuesto e `<image>` con `borderRadius`**:
   - Linux (`elur_yoga.cpp`, `elur_applicator.cpp`) y Android (`elurYoga.cpp`, `ElurRenderer.kt`) restringen la absorción como label al caso de hijo único `text` (paridad con Windows y `ElurSkiaTreeRenderer`). Con hijos compuestos (`row`/`column`/etc.), Linux materializa un `GtkFixed` interno en el `GtkButton` y Android promueve la vista a contenedor clicable accesible con rol `Button`, dejando el layout interno a Yoga.
   - Android materializa `<image>` con `ElurImageView`: `ViewOutlineProvider` + `clipToOutline` para `borderRadius` uniforme (HWUI) y `clipPath` cuando hay radios por esquina distintos.
4. **Época del gateway, anti-regresión en `/poll` y puerto estricto por defecto (`cli/sdui.mjs`)**:
   - Cada arranque del gateway genera un `epoch` único; `/poll?since=S&epoch=E` detecta `S > rev` o cambio de `epoch`, responde con `reset:true` y snapshot completo (o `changed:false, reset:true` si `rev===0`), reactivando la recuperación automática en clientes polling.
   - `elur sdui gateway` falla cerrado ante `EADDRINUSE` en su puerto canónico (salvo `--port-fallback`), evitando que clientes y MCP queden apuntando a un gateway ajeno. `--help`/`-h` imprime ayuda y termina con código 0 en todos los subcomandos CLI.
5. **Runtime `onEmit`, `mountA2uiSurface` y scaffold `--template sdui` (`src/sdui/intents.ts`, `src/sdui/a2uiSurface.ts`, `cli/create-app.mjs`)**:
   - `IntentContext.onEmit(name, args)` recibe todo `emit` no capturado por `actions[name]` (DOM-free, compatible con ES5/QuickJS/Hermes sin `Proxy`).
   - `mountA2uiSurface.apply` completa `surfaceId` e infiere la versión de la superficie cuando se aplican parches locales sin `surfaceId`.
   - El scaffold `--template sdui` cablea reactivamente `viewport` → `vw`/`vh` tanto en signals SDUI como en `dataModel` A2UI, reenvía `onEmit` a `/action`, y verifica criptográficamente todos los frames A2UI entrantes antes de aplicarlos.
6. **Endurecimiento de validación, `Expr.get` dinámico, tema A2UI e inspector (`src/sdui/envelope.ts`, `src/sdui/expr.ts`, `src/sdui/a2ui.ts`, `src/sdui/oracle.ts`, `cli/sdui.mjs`)**:
   - `POST /action` exige objeto JSON con `kind` válido, `payload` objeto opcional y cota de 64 KB.
   - `validateEnvelope` reporta error en `props.text` (`sdui.prop.text`) y en claves `style` en kebab-case o fuera de `STRICT_FLEXBOX_KEYS` (`sdui.style.key`); `accentColor` se incorpora a `STRICT_FLEXBOX_KEYS` y `STRING_FREE`.
   - Mensajes A2UI rechazados (`sdui.a2ui.data`, `sdui.a2ui.surface`, `sdui.a2ui.shape`, `sdui.a2ui.message`) bloquean `/publish` y `a2ui_publish` (`ok:false`, HTTP 400) sin mutar el estado del gateway ni incrementar `rev`.
   - `Expr` `get` evalúa recursivamente su segundo operando (`{ get: [Expr, Expr] }`) con índices enteros para arrays y `hasOwnProperty` para objetos (bloqueando `__proto__`/`constructor`/`prototype`).
   - A2UI soporta tokens de diseño por superficie vía `createSurface.metadata.theme` en v1.0 y `createSurface.theme` en v0.9 (`colorScheme: "light"|"dark"`, `primaryColor`, `backgroundColor`, `cardColor`, `textColor`, `mutedTextColor`, `borderColor`, `padding`), manteniendo intactos los defaults de ADR-0225 y el warning de `createSurface.theme` en v1.0 (ADR-0222).
   - `a2ui_inspect` hidrata automáticamente el `snapshotMessages` de la superficie desde el gateway cuando recibe deltas sin `createSurface`.
   - `OracleNode.unmeasured` suprime los warnings derivados `sdui.layout.zero-size` y `sdui.a11y.touch-target` sobre ejes no medidos por el oráculo.

## Consecuencias

- Sin ruptura de ABI binaria ni bump de `IR_VERSION` / `DL_ABI_VERSION` / `SDUI_VERSION`: las extensiones de protocolo (`a2ui: 1`, `frames`, `epoch`, `reset`) y de dialecto (`{ get: [Expr, Expr] }`, `IntentContext.onEmit`, `metadata.theme`) son aditivas y retrocompatibles con flujos sin firma cuando `requireSig` es `false`.
- Todo mensaje de UI vivo (SDUI y A2UI) en proyectos `--template sdui` queda autenticado extremo a extremo con Ed25519 y protegido contra rollback.
