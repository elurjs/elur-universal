# ADR-0174: Tabla estilo→Yoga compartida en `native/layout`

Fecha: 2026-10-13 · Estado: aceptado

## Contexto

El mapeo clave de estilo → setter de Yoga estaba triplicado:

- `targets/android/.../elurYoga.cpp` — la copia de referencia.
- `targets/linux/.../elur_yoga.cpp` — port literal (idéntica).
- `native/layout-oracle/oracle.cpp` — una tercera copia con
  divergencias reales: `alignSelf:stretch` mapeaba a `Auto` en vez de
  `Stretch`; `alignContent` no cubría `flex-start`/`space-around`/
  `space-evenly`/`baseline`; y soportaba `flex` que los hosts
  ignoraban.

El oráculo validaba su propia copia, no la de los hosts — un tercero
que escribiera un host hubiera tenido que escribir la cuarta.

## Decisión

`native/layout/elur_layout_style.{h,cpp}` (namespace `elur::layout`)
contiene la única tabla normativa: `applyStyleProp(node, key, num,
str, isNum)` + `edgeOf`/`pctOf`. Android, Linux y el oráculo la
compilan y llaman. `native/` sigue las reglas de `native/cesm/`:
engine-agnostic, platform-agnostic, sin JNI ni headers de SO.

Lo que queda en cada host (glue, no tabla):

- Android: el hook `layout` (delegado custom, ADR-0122), el skip de
  padding en hojas con measureFunc y los árboles de fila (ADR-0121).
- Linux: la misma guarda de padding en hojas medidas + su bookkeeping
  de `padL/padT/padR/padB` para el widget.
- Oráculo: solo el parseo `k=v` → `(num, str, isNum)` del wire.

## Correcciones que trae la unificación

Documentadas porque cambian comportamiento observable (fixes, no
cambio de wire — sin bump de ABI):

1. **`flex` numérico aplica en los hosts** (`YGNodeStyleSetFlex`):
   `flex` está en el vocabulario de estilos del IR y el oráculo ya lo
   aplicaba; Android/Linux lo trataban como estilo visual (ignorado).
   `flex` no numérico (`none`/`auto`) no es representable con ese
   setter — queda inaplicable.
2. **`gap`/`rowGap`/`columnGap` con string** (p.ej. `"10%"`) ya no
   fijan el gutter a 0: Yoga no tiene gutter porcentual, la prop queda
   inaplicable ("ausente, no 0").
3. **`flexGrow`/`flexShrink` exigen `isNum`** — mismo motivo.
4. **El oráculo converge** en `alignSelf:stretch`→`Stretch` y en la
   cobertura completa de `alignContent` (era aproximación suya).

## Verificación (2026-10-13)

- Oráculo: `bun cli/layout-oracle.mjs` → **31/31 casos, 0 drift**
  (>0.5pt) tras la convergencia.
- Linux: rebuild + `run-tck --host` → sesión 35/35, módulos 17/17.
- Android (Xiaomi, bridge real): rebuild + install + `run-tck --host
  "sh cli/tck-android.sh {dir} {name}"` → sesión 35/35, módulos 18/18.

## Alternativas descartadas

- **Generar la tabla desde un DSL**: sobredimensionado — la tabla es
  estable (~30 claves) y C++ es el único lenguaje común a los tres
  consumidores.
- **Dejar el oráculo con su tabla propia**: era la situación previa —
  validaba semántica que ningún host cumplía.
