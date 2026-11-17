# ADR-0215 — Módulo builtin `"ui"` (`measureInWindow` + `setBackIntercept`), `"http"` en Linux y correcciones de capa de app

Fecha: 2026-11-15 · Estado: aceptado

## Contexto

La revisión del árbol tras los bloques P1.2, P1.4, P1.6 y P1.7 detectó
cuatro brechas reales entre lo declarado y el comportamiento en ejecución:

1. **`NodeRef.measureInWindow()` nativo (P1.6)** devolvía `{0,0,0,0}` en
   Android y Linux al carecer de canal asíncrono de consulta geométrica.
2. **Back en ruta raíz con overlays (Android 16 `targetSdk 36` y Linux
   `Escape`)**: `MainActivity.backPressedCallback.isEnabled` seguía siendo
   `depth > 1` (cerrando la Activity con un modal abierto en raíz y
   disparando `onSwipeBegin` cuando `depth > 1`), y `targets/linux` no
   enrutaba `Escape` hacia `__elur_back`. Además, `ModalController.open()`
   descartaba el valor pasado a `close(result)`.
3. **`fetch` universal en Linux y cancelación en vuelo**: `src/native/http.ts`
   no tenía contraparte `ElurHttpModule` en `targets/linux` (pese a enlazar
   `libsoup-3.0`), no cancelaba la `Invocation` nativa al disparar
   `AbortSignal` y no registraba el handle builtin del host embebido sin
   negociación manual.
4. **`createForm` / `elurField` sobre `<text-input>` reales**: el adaptador
   buscaba `data.value` en vez de `data.text` (`EventDataMap["input"]`) y no
   ignoraba ecos `origin === "program"`, escribiendo `"[object Object]"` en
   campos de texto reales.

## Decisión

1. **Módulo host builtin `"ui"` (`uiModuleDef`, `NATIVE_ABI_VERSION = 7`)**
   implementado en Android (`ElurUiModule.kt`, `threading = "main"`) y Linux
   (`elur_ui_module.cpp`), sin añadir opcodes ni alterar `ElurBridge`
   (`BRIDGE_ABI_VERSION = 1` intacto):
   - `measureInWindow({ id }) → { x, y, width, height }` en unidades lógicas
     relativas a la superficie raíz (`getLocationInWindow` en Android;
     `gtk_widget_compute_bounds` con fallback determinista a `layX/layY/layW/layH`
     de Yoga antes de la primera asignación GTK en Linux). `createEmbeddedHost`
     fuerza `flush()` de ops pendientes antes de invocar para garantizar orden
     FIFO creación/layout → medida.
   - `setBackIntercept({ active }) → {}`: `ScreenHost` notifica transiciones de
     `backInterceptors.length > 0`. En Android habilita `OnBackPressedCallback`
     (`depth > 1 || hasBackInterceptors`) e inhibe el preview de swipe-pop
     mientras haya un overlay modal activo; en Linux habilita `Escape → __elur_back`.
2. **`ModalController<T>` y `ToastOptions.action`**: `open()` devuelve
   `Promise<T | undefined>` resuelta con el argumento de `close(result)` /
   `dismiss(result)` (o `undefined` por backdrop/Back), y `createToast` admite
   `action: { label, onPress }`.
3. **Módulo `"http"` en Linux (`elur_http_module.cpp`) y `AbortSignal`**:
   transporte asíncrono sobre `libsoup-3.0` con validación por salto (`SOUP_MESSAGE_NO_REDIRECT`,
   máx. 5 saltos, `allow` / bloqueo de rangos privados, techo 4 MiB, timeout
   10 s) y cancelación cooperativa por `GCancellable` conectada a `Invocation.cancel()`.
4. **Correcciones en `forms`, `kv`, `primitives` y estilos portables**:
   - `toCoreInputEvent` extrae `text`/`progress`/`value`/`checked` e ignora
     `origin === "program"`.
   - `persisted()` cachea `KvStore` por `ModuleEntry` (`WeakMap`) y preserva
     escrituras previas a hidratar.
   - `createTabs` añade navegación por teclado (`ArrowLeft`/`ArrowRight`/`Home`/`End`)
     y `createPinInput` ignora `origin === "program"` y soporta pegado.
   - `ElurBoxDrawable` / `ElurRenderer` y `elur_applicator.cpp` materializan
     radios por esquina (`borderTopLeftRadius`…), `backgroundGradient`, `cursor`
     y `objectFit` (`scale-down`/`none`), e incluyen `maxLines`/`ellipsize` en
     `measureKey` off-UI.
   - `elur dev --target linux` soporta watch, `--dev-fast` y reinicio limpio del
     binario GTK4.

## Alternativas descartadas

- **Añadir métodos síncronos en `ElurBridge` para medir nodos** — violaría la
  obligación de host de no bloquear `js → ui` en perfil `D` (Android).
- **Opcode nuevo para `measure` o `modal`** — prohibido por ADR-0145.

## Consecuencias

- `P1.2` (back en raíz + resultado de modal), `P1.6` (`NodeRef.measureInWindow`
  nativo) y `P1.7` (`elur dev --target linux`) quedan cerrados en los 3 targets.
- `DL_ABI_VERSION = 11`, `NATIVE_ABI_VERSION = 7` y `BRIDGE_ABI_VERSION = 1`
  permanecen intactos.
