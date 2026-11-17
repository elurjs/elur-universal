# ADR-0218 — Gateway SDUI/A2UI en vivo (CORS + SSE + poll), herramientas MCP completas y scaffold `--template sdui` autónomo en npm

Fecha: 2026-11-16 · Estado: aceptado

## Contexto

El flujo de desarrollo y demostración multiplataforma impulsado por agentes IA (Google A2UI + Elur SDUI) tenía cuatro brechas operativas para consumidores instalados desde npm:

1. `@elurjs/universal` declaraba `@elurjs/i18n`, `@elurjs/kv` y `@elurjs/location` en `dependencies` pese a que `src/` y `cli/` no los importan (solo `examples/` y `tests/` del monorepo), acoplando el core a plugins opcionales y copiando sus referencias en `ElurModuleRegistrar.kt` durante `elur create`.
2. `elur sdui gateway` carecía de cabeceras CORS para clientes Web y solo ofrecía `POST /serve` puntual sin canal de publicación en caliente compatible tanto con navegadores (`EventSource` SSE) como con `ElurHttpModule.kt`/`elur_http_module.cpp` (peticiones con timeout duro de 10 s sin streaming infinito).
3. `elur sdui catalog` y el servidor MCP `elur sdui mcp` no exponían las 37 operaciones vigentes de `Expr` (`EXPR_OPS`), ni el catálogo A2UI, ni herramientas para inspeccionar streams Google A2UI con `yoga_oracle` o publicar en vivo al gateway; además `yoga_oracle` abortaba con `ENOENT` en máquinas sin `cmake`.
4. `lowerDocument` en modo `live` reiniciaba el contador local de handlers (`__sdui_h0`), lo que colisionaba en el registry compartido de `ScreenHost` al reemplazar un documento SDUI/A2UI por una revisión posterior.

## Decisión

1. **Desacople de plugins opcionales en npm:** `@elurjs/i18n`, `@elurjs/kv` y `@elurjs/location` pasan a `devDependencies` de `@elurjs/universal`, y `cli/create-app.mjs` limpia `ElurModuleRegistrar.kt`, `ELUR MODULE SOURCES` y `ELUR MODULE PERMISSIONS` al copiar `targets/android`.
2. **Prefijo monótono de handlers en `lowerDocument` (`live`):** en montajes `mode !== "static"`, los identificadores internos llevan un prefijo monótono por montaje (`__sdui_<seq>_*`) para evitar que el teardown diferido de `ScreenHost` borre handlers del nuevo documento; `mode: "static"` conserva salida determinista.
3. **Gateway SDUI/A2UI en vivo (`cli/sdui.mjs gateway`):**
   - Cabeceras CORS completas y preflight `OPTIONS` (`204`).
   - `POST /publish` para envelopes SDUI (con auto-firma Ed25519 y `seq` monótono opcional vía `--key`) y mensajes Google A2UI (`append: false` superficie completa, `append: true` parches O(1) `updateDataModel`).
   - Doble canal de suscripción: `GET /stream` (SSE para Web) y `GET /poll?since=<rev>` (JSON instantáneo para Android y Linux).
   - `POST /action` y `GET /actions` para retorno bidireccional de interacciones del usuario hacia el agente.
4. **Catálogo normativo y MCP ampliado (`cli/sdui.mjs mcp`):**
   - `EXPR_OPS`, `A2UI_VERSIONS`, `A2UI_COMPONENTS` y `A2UI_BASIC_CATALOG` exportados desde `src/sdui/` como fuente única.
   - Nuevas tools MCP: `a2ui_inspect`, `sdui_publish`, `a2ui_publish` y `sdui_actions`.
   - Si `cmake` no está instalado en la máquina del consumidor, `tryRunOracle` emite warning `sdui.oracle.cmake_missing` y conserva todas las validaciones de esquema, `Expr`, capacidades y semántica estática sin abortar el MCP.
5. **Scaffold `elur create <dir> --template sdui`:** genera claves Ed25519 locales (`keys/app.key`, `keys/app.pub`), firma el documento semilla `docs/home.envelope.json`, escribe `.gemini/settings.json` y `.mcp.json` apuntando a `./node_modules/@elurjs/universal/cli/elur.mjs`, y crea un cliente universal (`mountApp`) con verificación Ed25519 en WebCrypto (Web) y módulo nativo (Android/Linux) más `mountA2uiSurface` O(1).

## Consecuencias

- Sin cambio en `IR_VERSION`, `DL_ABI_VERSION`, `SDUI_VERSION` ni opcodes del wire: todas las adiciones son compatibles hacia atrás en protocolo HTTP/MCP y tooling.
- `@elurjs/universal` puede publicarse en npm sin depender de paquetes de dominio externos.
