# ADR-0241 — Endurecimiento de Conformidad `GW-T3` (`tck-server`), Preservación de Estado en `updateComponents` y Auditoría JSON↔Markdown de Benchmarks

- **Estado**: Aceptado (2026-12-05)
- **Alcance**: `spec/elur-sdui-spec/CONFORMANCE.md`, `cli/tck-server.mjs`, `cli/tck-server.d.mts`, `server-sdks/go/gateway.go`, `server-sdks/python/elur_sdui_server/gateway.py`, `src/sdui/a2uiSurface.ts`, `benchmarks/sdui-maintenance-bench.mjs`, `cli/bench-compare-android.sh`, `cli/check-bench-json.mjs`, `tests/unit/test-sdui-fase2-server-tck.test.ts`

## Contexto

Una auditoría externa sobre el commit `62945cb` (`v0.4.3`) identificó cuatro brechas concretas:

1. **Brecha entre `CONFORMANCE.md` y el TCK ejecutable `GW-T3`**: `CONFORMANCE.md` listaba `prompts/list`, `sdui_schema`, `sdui_simulate`, `sdui_diff`, `/.well-known/agent.json` y `POST /interop/ag-ui` bajo `GW-T3`, pero `cli/tck-server.mjs` solo validaba `GET /stream` y `MCP initialize`. Como consecuencia, el SDK de Python devolvía `-32601` en `prompts/list` y `sdui_simulate` pasando `GW-T3`.
2. **Error `fetch failed` en el test HTTP `413` del SDK Python**: `_read_body()` en `server-sdks/python/elur_sdui_server/gateway.py` devolvía un sentinel sin drenar el socket entrante, cerrando la conexión TCP mientras el cliente `fetch()` aún escribía el payload (>1 MB) y provocando `ECONNRESET`.
3. **Pérdida de borradores y foco al llegar `updateComponents`**: `mountA2uiSurface()` preservaba borradores en `updateDataModel` (parche O(1)), pero ante un cambio estructural `updateComponents` desmontaba y remontaba la superficie sin sincronizar las signals two-way vivas ni ofrecer un hook de estado efímero (foco, selección, scroll).
4. **Coherencia verificable de JSONs de benchmark y test C-ABI en clones limpios**: `cli/bench-compare-android.sh` guardaba solo la ráfaga más grande de Flutter (`61` frames) en vez de todas las ráfagas combinadas (`367` frames), impidiendo a terceros recalcular la tabla desde el JSON; además `test-sdui-fase2-server-tck.test.ts` exigía `libelur_layout_taffy.so` compilado localmente aunque solo ejecutaba los prebuilt `layout_oracle` y `layout_oracle.wasm`.

## Decisión

1. **Conformidad `GW-T3` verificada punto por punto + extensión `GW-T3+verify`**:
   - `spec/elur-sdui-spec/CONFORMANCE.md` separa explícitamente **`GW-T3` obligatorio** (`GET /stream`, MCP `initialize`/`tools/list`/`resources/list`/`prompts/list`/`prompts/get`, `GET /.well-known/agent.json` y `POST /interop/ag-ui`) de **`GW-T3+verify` opcional** (`--verify-tools`: `sdui_schema`, `sdui_simulate`, `sdui_diff` para gateways con oráculo/reconciler in-process).
   - `cli/tck-server.mjs` ejecuta y valida las respuestas observables de cada uno de los 8 checks obligatorios de `GW-T3` (más 2 checks cuando `--verify-tools` está activo).
   - Implementados `resources/list`, `prompts/list` y `prompts/get` en Go (`server-sdks/go/gateway.go`), y `prompts/list`, `prompts/get`, `GET /.well-known/agent.json`, `POST /interop/ag-ui` más drenaje real de socket en `_read_body()` (hasta 8 MB en chunks de 64 KB) en Python (`server-sdks/python/elur_sdui_server/gateway.py`).
2. **Preservación de borradores y estado efímero en `updateComponents`**:
   - `src/sdui/a2uiSurface.ts` añade `A2uiEphemeralState`, `A2uiMountHandle.{captureState,restoreState}` y `preserveDrafts` (default `true`): antes de desmontar por `updateComponents`, sincroniza las signals two-way al `dataModel` (`sync()`) y captura foco/selección/scroll, restaurándolos inmediatamente tras montar el nuevo árbol.
   - Añadido escenario #13 en `benchmarks/sdui-maintenance-bench.mjs` para impedir regresiones.
3. **Coherencia auditable de benchmarks y test C-ABI portable**:
   - `cli/bench-compare-android.sh` persiste todas las ráfagas de Flutter (`bursts[]` + rangos y suma exacta de `totalFrames`), actualizado en `benchmarks/android-pulsefeed-1000/results/2026-12-05-redmi-note-15-v0.4.3/flutter-{release,debug}.json`.
   - Añadido `cli/check-bench-json.mjs` como gate de coherencia entre JSONs crudos y tablas Markdown.
   - `tests/unit/test-sdui-fase2-server-tck.test.ts` valida `elur_layout.h` y los binarios prebuilt en clones limpios, comprobando `libelur_layout_taffy.so` cuando existe build local, y activa `verifyTools: true` sobre `@elurjs/sdui-server`.

## Consecuencias

- Los 3 SDKs (TS/JS con `GW-T3+verify`, Go y Python) pasan al 100 % el TCK `GW-T3` endurecido (incluyendo `413` limpio sobre `fetch` real en Python).
- El benchmark de mantenimiento iterativo sube a **13/13 PASS** verificando preservación de borrador, foco y selección incluso ante reorganizaciones estructurales `updateComponents`.
- `cli/check-bench-json.mjs` garantiza que ninguna cifra publicada en `benchmarks/android-pulsefeed-1000/README.md` pueda divergir de los JSON de evidencia.
