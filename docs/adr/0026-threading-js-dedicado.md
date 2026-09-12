# ADR-0026: Modelo de threading Android — runtime JS en hilo dedicado

- **Estado**: aceptado — implementado (QuickJS + Hermes)
- **Fecha**: 2025
- **Contexto**: §6.1 (worklets en mini-contexto QuickJS-ng sobre el hilo
  UI), ADR-0025 (contrato worklet + runners pluggables)

## Contexto

El modelo de worklets del documento (§6.1) reproduce Reanimated: un
mini-contexto QuickJS-ng **en el hilo UI** corre los worklets sin cruzar
el bridge por frame, inmune al jank del JS principal. Esa premisa exige
que el runtime principal viva en **otro** hilo — si el JS principal ya
corre en el hilo UI, un segundo contexto en el mismo hilo comparte el
mismo presupuesto de frame y no aporta rendimiento.

Hasta este ADR, el runtime JS (QuickJS-ng y Hermes) corría en el hilo
main/UI: `init` evaluaba el bundle desde `onCreate` y `callHandler`
ejecutaba JS en el hilo llamante (main). Ningún `HandlerThread` existía.

## Decisión

El runtime JS pasa a un **`HandlerThread` dedicado** (`JsThread`) que
posee `JSRuntime`/`JSContext` (o el sandbox Hermes) en exclusiva:

- **Entrantes (main → JS)**: todos los puntos JNI
  (`init`, `callHandler`, `callHandlerWithString`, `flushPending`,
  `flush`, `setViewport`, `setGcEnabled`, `destroy`) son fire-and-forget
  → el bridge postea cada llamada al `Handler` del hilo JS. El orden
  FIFO del handler preserva exactamente la semántica single-threaded
  previa.
- **Salientes (JS → main)**: los callbacks C++→Kotlin
  (`applyDisplayList`, `applyDisplayListBinary`, `requestFrame`) postean
  al hilo main (`container.post`). La aplicación de DisplayOps a Views
  ocurre siempre en main.
- **Excepción síncrona**: `measureNode` (callback del árbol Yoga C++
  durante `flushOps`) retorna `Long` — no se puede postear. Corre en el
  hilo JS por diseño: `view.measure` sobre hojas no exige hilo UI. El
  mapa `views` pasa a `ConcurrentHashMap` — es el único acceso
  cross-thread (lectura en JS thread, escritura en main).
- **`requestFrame` (ADR-0025)**: invocado desde el hilo JS. Registra el
  `Choreographer` en main via `container.post`; el callback vuelve a JS
  via `callHandler`/`flushPending` (posteados). El tick del worklet
  runner corre en el hilo JS; sus ops postean a main — ~1 hop extra por
  frame vs. el modelo final, documentado.
- **`destroy`**: postea `nativeDestroy` (libera ctx/rt en el hilo JS) y
  luego `quitSafely()` — los mensajes pendientes anteriores se procesan,
  los posteriores se descartan. Re-init en el mismo proceso no está
  soportado (destroy ≈ fin de la Activity).

## Consecuencias

- **El trabajo JS ya no bloquea el hilo UI**: un reconcile pesado, un
  loader síncrono o GC dejan de jank-ear input/draw directamente. Es
  beneficio propio, no solo prerequisito.
- **`UIThreadRunner` queda desbloqueado**: un segundo contexto QuickJS-ng
  en el hilo UI ahora sí es "otro hilo" — sus writes aplican Views sin
  esperar a que el hilo JS termine su trabajo. La fase nativa pendiente
  de ADR-0025 construye sobre esto.
- **Latencia**: cada entrada main→JS suma un post (~µs). Eventos y
  back/deep-link lo absorben sin efecto visible. El path JSON
  (`applyDisplayList` → `pendingBatches` → frame callback) gana ~1 frame
  de latencia por el doble hop; el path binario (`flushOps`) aplica al
  siguiente tick del main loop — mismo frame en la práctica.
- **Swipe-back (ADR-0013)**: `onSwipeBegin` ya no puede drenar ops
  síncronamente — el preview monta de forma asíncrona y
  `captureSwipePrev` (lazy, en el primer move) cubre el hueco. A dx≈0 el
  retardo de la previa es imperceptible.
- **Race conocida y acotada**: `measureNode` lee `views` en el hilo JS
  mientras main puede mutar la View medida. Ventana estrecha sancionada
  por el diseño original ("corre en el hilo JS…"); el mapa es concurrent.
- **Hermes y QuickJS comparten `JsThread`**: solo un engine está activo
  por sesión (extra `engine` del intent); ambos postean al mismo hilo.

## Alternativas consideradas

- **JS en main + segundo contexto en el mismo hilo**: aislamiento real
  del código worklet, pero cero beneficio de rendimiento — mismo
  presupuesto de frame. Descartada: implementaría la letra del §6.1 sin
  su espíritu.
- **Executor con `Future` para llamadas con retorno**: ninguna entrada
  main→JS retorna valor (todas void) — innecesario. `measureNode` es la
  única síncrona y va en dirección contraria (JS→Kotlin).
- **Looper propio por engine**: un solo engine activo por sesión;
  compartir `JsThread` reduce superficie y garantiza orden global.

## Verificación

- Compile-check: `assembleDebug` (Kotlin + ambos bridges JNI).
- Los tests JS (unit/parity) no cambian — el threading es ortogonal al
  contrato JS.
- **Pendiente física** (sin emulador en el entorno de desarrollo):
  frame timing bajo carga JS, swipe-back con prev asíncrona, GC pauses
  en el hilo JS vs jank visible.
