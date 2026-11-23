# Stress on-device — pipeline `ui`` → reconciler → DL → JNI → Views

- **Fecha**: 2026-09-11
- **Entorno**: emulador `sdk_gphone64_x86_64` (Pixel 7 AVD), Android 15
  (API 35), x86_64, build `debug`, engine **QuickJS-ng** (default).
- **Bundle**: `tests/device/stress.ts` → `elurStress.js`
  (`am start -e appAsset elurStress.js -e benchmark true`).
- **Nota**: números de emulador x86_64 — no representan hardware real;
  sirven para *localizar* cuellos de botella, no para claims finales.

## Metodología

Sin logging por frame (DoD): `benchmark` extra silencia `[binary-perf]`.
Tres cronómetros por escenario:

- `wall` — tiempo total del escenario (Date.now en hilo JS).
- `ops` — DisplayOps emitidas por el reconciler (JS).
- `jniMs`/`jniOps` — dentro de `ElurBridge.flushOps` = encode C++ +
  observación Yoga + layout + marshal JNI + post a main.

Lado UI: `dumpsys gfxinfo` (frame stats) + `dumpsys meminfo`.

## Resultados (run limpio, benchmark=on) — baseline

| Escenario | Cifra | Lectura |
| --- | --- | --- |
| `mount-500` | build+reconcile **674ms**, flush 124ms, **8010 ops** | ~2000 nodos → 0.33ms/nodo en QuickJS |
| `burst-mount-300` | 32ms, 1203 ops | montaje medio |
| `burst-300` ×5 | writes+reconcile **7–11ms**, flush 1ms | 300 update-text/frame son baratos |
| `flush-2000` | **0.045ms/flush** (2000 ciclos write+flush) | emit+encode+JNI+post ≈ gratis |
| `churn-mount-300` | 127ms, 1805 ops | |
| `churn-300` ×20 | **diff ~32ms + flush ~30ms** por ronda (~470 ops) | ver hallazgo 1 |
| `worklet-2s` | **19.7 fps** (42 frames/2.13s), 24 ops/frame, jni 0.4ms/frame | ver hallazgo 2 |
| `spring-16` (width) | settle 1238ms, 19 flushes (~15fps) | width dirty → relayout cada frame |
| `nav-storm-20` | push **~26–35ms**, pop ~7–12ms, 9936 ops totales | push = mount 80 filas + layout |
| `destroy-500` | 1 op (`delete-node` del root) | teardown real = delete subtree nativo |
| gfxinfo suite | **68.8% janky**, p50=69ms, p90=117ms, p99=550ms, Slow UI=115 | main saturado bajo tormenta |
| meminfo | PSS **168MB** (native heap 84MB) | QuickJS+Yoga+~2700 Views |

## Re-medición tras fix layout-delta (misma suite, mismo dispositivo)

`elurYoga.cpp`: `Entry` cachea el último layout emitido por nodo;
`emitLayout` solo emite op si el rect cambió (coords parent-relativas:
un hijo sin cambio propio no re-emite — la View viaja con su padre).
Fix interno del encoder — el wire/ABI no cambian.

| Escenario | Baseline | Post-fix | Δ |
| --- | --- | --- | --- |
| `mount-500` wall | 799ms | 562ms | **−30%** |
| `burst-300` ×5 wall | 389ms | 100ms | **−74%** |
| `churn-300` ×20 wall | 2454ms | 1683ms | **−31%** |
| `worklet-2s` fps | **19.7** | **60.0** | frame rate pleno |
| `nav-storm-20` wall | 2094ms | 708ms | **−66%** |
| `spring-16` jniCalls | 19 | 64 | corre a ~40fps reales |
| gfxinfo janky | **68.8%** | **12.0%** | p50 69→16ms, p90 117→20ms, vsync perdidos 50→2, Slow UI 115→8 |
| meminfo PSS | ~173MB | ~150MB | |

Conclusión: la amplificación de layout era EL cuello — mataba el frame
rate de worklets (main ahogado aplicando ~2700 ops layout/frame → el
post de `requestFrame`→Choreographer hacía cola) y multiplicaba el
coste de cada flush estructural. El "backpressure" observado era en su
mayoría síntoma de esto, no un problema de scheduling independiente.

## Cuellos de botella (orden de impacto)

### 1. Re-emisión de layout de TODO el árbol por frame dirty — RESUELTO ✅

`elurYogaObserveAndLayoutQjs` (dlEncoderQjs.cpp): cualquier op
estructural o `update-style` de clave de layout marca `g_dirty` →
`yogaLayoutIfDirty` recalculaba `YGNodeCalculateLayout(root)` y emitía
un `layout` op **por cada nodo** (DFS completo, sin diff). Con ~2700
nodos: +2700 ops por frame dirty.

**Fix aplicado** (mismo día): `Entry` en `elurYoga.cpp` cachea
`lastL/lastT/lastW/lastH` + flag `emitted`; `emitLayout` emite solo el
delta (comparación NaN-safe). Efecto medido en la tabla de arriba:
worklet 19.7→60fps, jank 68.8%→12%, churn −31%, nav −66%.

El cálculo de Yoga ya era incremental internamente (solo ramas dirty);
lo que amplificaba era la *emisión*. El DFS sigue siendo O(N) de
recorrido pero solo emite O(cambio) — medido: barato a esta escala.

### 2. Backpressure productor→consumidor — residual, no dominante

Tras el fix, el worklet corre a 60fps incluso con la cola de applies.
Queda como observación: `flush-2000` encola ~2000 Runnables a main que
drenan durante segundos; un productor sostenido más rápido que el
consumidor no tiene freno. Si aparece en un caso real: coalescing
latest-wins de ops `layout`/`update-style` por nodo dentro del decoder.

### 3. Mount/reconcile throughput — coste honesto pero alto

674ms para ~2000 nodos en QuickJS (0.33ms/nodo: effects + op emission).
En el arranque es el coste dominante del cold-start; por pantalla de
nav (80 filas ≈ 490 ops) son los ~26–35ms del push.

No es un bug — es throughput JS. Si hiciera falta: create-node batched
(op única de sub-árbol) reduciría ops×4.

### 4. Keyed diff ~32ms/ronda (300 items, ~470 ops emitidas)

El diff estructural es el segundo coste JS. Aceptable en interacción
(un solo churn por gesto), visible en tormenta.

## Lo que NO es cuello de botella (confirmado)

- **Encode binario + JNI**: 0.045ms por ciclo flush; ~1ms por frame de
  300 ops. `flushOps` (encode nativo + observe + send) es gratis a esta
  escala.
- **update-text puro**: 300 writes → 1ms de flush; no ensucia Yoga
  (no se observa en `yogaObserveOpQjs`).
- **Worklet tick JS**: 24 signal writes + fn ≈ <1ms/frame — el loop
  JS sobra; el problema es la entrega (hallazgo 2), no el cómputo.

## Notas de comportamiento descubiertas

- `reconciler.dispose()` **no emite DisplayOps** — solo corre disposes
  (effects/worklets). El teardown visible es detach+`destroyNode` del
  root; quien dispone sin ops deja las Views nativas hasta que llegue
  un delete-node. Documentar en el contrato del reconciler.
- El primer `create-node` (id=1) es el container — reconcilers
  posteriores deben compartir `idMap` + `idPrefix` (como ScreenHost) o
  los ids colisionan. La suite lo hace así (`mountSection`).
- **idMaps independientes colisionan por número** — `toId` arranca en
  1 por mapa; dos reconcilers con mapas distintos que comparten `emit`
  pisan los mismos ids numéricos (los screens de ScreenHost sobre-escriben
  `views[2..90]` = hijos de s1 → "Stress" quedó huérfano visible). Los
  insert-child sobre ids colisionados se descartan silenciosos
  (`child.parent != null`). La suite usa `idMap`+`idPrefix` compartidos
  entre sus secciones; ScreenHost no acepta inyección de idMap — corre
  al final. Pendiente: opción `idMap` en `createScreenHost` o espacio
  de ids reservado por montaje.
- **NPE en `insertChild` caso Button-label** (bug encontrado por crash
  en esta suite): el reconciler emite `insert-child(button→text)`
  antes que `(row→button)` → `setText` sobre Button sin `LayoutParams`
  → `checkForRelayout` NPE. Fix: `insertChild` asigna LP WRAP_CONTENT
  si el botón aún no está attachado.
- GC ART concurrente observado (~110ms pausa total en background) sin
  impacto medible en el hilo JS.
- La suite termina mostrando los resultados en pantalla
  (`scroll-view` absolute-fill con el log `[stress]` completo).

## Repetición

```bash
cd framework
bun run build:android            # genera elurStress.js en assets
cd targets/android && ./gradlew installDebug
adb shell am start -n com.elur.universal/.MainActivity \
    -e appAsset elurStress.js -e benchmark true
# esperar ~40s →
adb logcat -d | grep "\[stress\]"
adb shell dumpsys gfxinfo com.elur.universal
```
