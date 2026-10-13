# ADR-0179: Eventos de gesto y teclado — longPress, pan, submit, shortcut (EVENT_CONTRACT 5)

Fecha: 2026-10-13 · Estado: aceptado

## Contexto

El vocabulario universal (§3.3) declaraba desde v3 `longPress`,
`shortcut`, `pan` y `submit`, pero `EventDataMap` no les daba forma (ni
siquiera eran un `EventName` tipable) y la matriz `EVENTS_CAPABILITY`
lo admitía en voz baja:

| Evento | Web | Android |
| --- | --- | --- |
| `longPress` | no | no |
| `shortcut` | no | no |
| `pan` | approx (un `pointerdown` suelto) | no |
| `submit` | approx (evento DOM `submit`, que sin `<form>` nunca dispara) | no |
| `hover`, `contextMenu`, `pointer`, `key` | exact | no |

Ocho de los diecisiete eventos no existían en Android. En Linux, `key`
emitía nombres de keyval GDK (`Return`, `Left`, `BackSpace`) en vez del
vocabulario DOM que el contrato exige, y `contextMenu` salía en el
envelope como `contextmenu`.

## Decisión

### Payloads (EVENT_CONTRACT 4 → 5)

Se añaden a `EventDataMap` (src/events.ts):

- `hover: {}` — solo la entrada; salida y movimiento viajan por `pointer`.
- `longPress: {x, y}` — lógicas, relativas al nodo. Un long-press
  consumido no produce además `press`.
- `pan: {phase: "start"|"move"|"end"|"cancel", x, y, dx, dy}` — `start`
  al superar el umbral de desplazamiento; `dx/dy` acumulado desde el
  inicio. Un pan iniciado no produce `press`.
- `submit: {text}` — acción principal de un `text-input`: Enter físico o
  la acción del IME (la etiqueta la elige `enterkey`). Nunca durante
  composición.
- `shortcut: {combo}` — combo canónico.

Es un cambio del contrato de eventos (regla 4 de AGENTS): bump a 5. Los
hosts serializan `v` en el envelope y `parseEnvelope` es fail-closed, así
que Android (`EVENT_CONTRACT_VERSION_HOST`) y Linux (`EVENT_CONTRACT_V`)
suben con él.

### Umbrales: los del SO

Android usa `ViewConfiguration` (long-press timeout, touch slop); Linux
`GtkGestureLongPress` (`gtk-long-press-time`) y `gtk-dnd-drag-threshold`;
web, 500 ms y 8 px (`LONG_PRESS_MS`, `GESTURE_SLOP_PX`). Un umbral único
impuesto por Elur contradiría la convención de cada plataforma, que es
lo que el usuario espera.

### `shortcut`: el parser vive solo en JS

La prop `shortcut` (forma libre: "Mod+S", "Ctrl + Shift + K", "Esc") se
normaliza en el reconciler (src/ir/shortcut.ts) a la forma canónica
`ctrl+alt+shift+meta+tecla` (tecla en vocabulario `KeyboardEvent.key`
en minúsculas; tokens `space`/`plus`) y viaja en el `payload` del
`attach-event` — el mismo canal que ya llevaba `{key}` de las filas de
lista (ADR-0054). La prop no llega a los hosts como `update-props`. Cada
backend construye la misma forma desde su evento de tecla y compara
strings: ningún host reimplementa el parser. `mod` = meta en Apple y
ctrl en el resto.

Ámbito ventana: el combo dispara mientras el nodo está montado, con
independencia del foco. Con varios bindings del mismo combo gana el
último adjuntado (un diálogo montado encima tapa al de la pantalla). Las
teclas sin ctrl/alt/meta no disparan con el foco en un campo de texto
(escribir "a" no es un atajo); escape y f1–f24 sí. El backend consume la
tecla (web `preventDefault`; Android y Linux la tragan en el nivel de
ventana). Solo valor estático: un combo reactivo re-registraría atajos
globales por frame.

Por qué no un canal host→JS de teclas globales con el matching en JS:
el host no podría consumir la tecla de forma síncrona (el hilo JS es
asíncrono en Android), y un atajo de app que además dispara la acción
del SO (Ctrl+S abriendo el diálogo de guardar del navegador) no es un
atajo.

### Por backend

| | Web | Android | Linux |
| --- | --- | --- | --- |
| `longPress` | timer en `pointerdown`, cancelado por slop/up | `OnLongClickListener` (también en filas template de lista nativa) | `GtkGestureLongPress`, reclama la secuencia |
| `pan` | captura de puntero + `touch-action:none` | `OnTouchListener` con slop; `requestDisallowInterceptTouchEvent` | `GtkGestureDrag`, reclama al superar el umbral |
| `submit` | Enter en `<input>` (no en `<textarea>`) | `OnEditorActionListener` (acción IME o Enter) | `GtkEntry::activate` |
| `shortcut` | `keydown` por documento | `Activity.dispatchKeyEvent` | key controller en captura sobre la ventana |
| `hover`/`pointer` | `pointerenter/leave/move` | `OnHoverListener` (no consume: el estado hovered nativo sigue) | `GtkEventControllerMotion` |
| `contextMenu` | `contextmenu` | `OnContextClickListener` | click secundario |
| `key` | `keydown` | `OnKeyListener` + tabla keycode → DOM | tabla keyval → DOM |

En Android, `start`/`end`/`cancel` del pan van por el canal discreto y
solo `move` se coalesce (el runnable coalescido precede al discreto
siguiente en la cola del hilo JS — ningún extremo del gesto se pierde).
En Linux, un nodo con `@key` toma el foco con un clic (paridad con un
`tabindex` web) sin reclamar el gesto.

## Verificación

- Unit (jsdom): `tests/unit/test-gesture-events.test.ts` — normalización,
  payload del reconciler y los cuatro eventos en el backend web (timers,
  slop, supresión del press, ámbito de edición, pila de atajos).
- Paridad QuickJS-ng/Hermes: `tests/parity/shortcut.js` (parser y payload).
- JVM: `ElurShortcutTest` — la forma canónica del host Android coincide
  con la de JS.
- Linux con entrada real (XTest + AT-SPI, `tests/tck/events.ts`): 9
  carriles TCK-EV en `cli/tck-platform-linux.mjs` (long-press en el
  centro exacto del nodo sin press, tap posterior = press, pan
  `dx=160 dy=10`, submit, atajo con y sin foco de edición y combo exacto,
  nombres DOM de tecla, máscara de `keyboard=password`). Harness 29/29.
- Android físico con entrada real (`ElurEventsTckTest`, UiDevice +
  dumpWindowHierarchy; `adb shell input` no sirve en MIUI — filtra
  swipes/holds, solo pasan taps): 10/10 TCK-EV en Xiaomi charoite
  (API 36, QuickJS-ng), `cli/tck-events-android.mjs`, reporte
  `docs/benchmarks/tck-events-android-2026-10-13/`.

## Consecuencias

- Los ocho huecos de Android y los dos eventos que nadie despachaba se
  cierran; las divergencias de capacidad de eventos web↔Android pasan a
  cero.
- Hallazgos del camino, corregidos: el aplicador Linux leía `keyboardType`
  y la prop del vocabulario es `keyboard` (nunca llegaba a GTK); con
  `password` no enmascaraba; `key` usaba nombres GDK; `contextMenu` salía
  en minúsculas; el registro de listeners web liberaba distinto en
  detach, delete-node, reset-node, unmount y destroy (`pointer` dejaba
  vivas sus tres fases).
- Límite declarado: `shortcut` con valor reactivo no se soporta. En
  Android, `pan` no está disponible en filas template de lista nativa
  (el swipe de fila es `swipeDismiss`, worklet de UI).
