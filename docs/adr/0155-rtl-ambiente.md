# ADR-0155 — Dirección ambiente RTL en el árbol Yoga nativo

Estado: implementado y verificado en emulador (2026-10-07, API 35,
sdk_gphone64_x86_64 — carril `rtl` de la matriz: 168/168, 0 divergentes
en home).

## Contexto

El carril `rtl` de la matriz (ADR-0154) mostró la divergencia más grande
de toda la corrida: 157/168 nodos divergentes en home. Causa raíz:
**Yoga siempre calculaba con `YGDirectionLTR` hardcodeado** — las cinco
llamadas `YGNodeCalculateLayout` de `elurYoga.cpp` recibían LTR aunque
el sistema estuviera en RTL (`force_rtl`, locale árabe/hebreo). El prop
por nodo `direction:"rtl"` sí existía (ADR-0118,
`YGNodeStyleSetDirection`), pero la dirección *ambiente* nunca llegaba
al root: los nodos con `direction:Inherit` (todos, por defecto) heredan
del parámetro `direction` de `CalculateLayout`, no de estilos.

El hallazgo adicional: `settings put global force_rtl` es una clave que
`settings` crea sin que el framework la lea; el dev option real es
`force_rtl_direction`, y en emuladores API 35 ni siquiera éste propaga
`ldrtl` al `Configuration` de la app (medido por dumpsys — la activity
seguía en `ldltr`).

## Decisión

1. **Plumbing ambiental**: `yogaSetViewport(w, h, density, rtl)` —
   cuarto parámetro que alimenta el global `g_direction`, usado en
   *todas* las pasadas `CalculateLayout`: árbol principal
   (`yogaLayoutIfDirty`), medida de hojas (`yogaMeasureChild`) y árboles
   de fila de `ElurListView` (`yogaRowLayout`). Kotlin lo reporta desde
   los cuatro puntos donde ya se empuja el viewport: `onCreate` (dos),
   `onConfigurationChanged` (`newConfig.layoutDirection` — RTL puede
   llegar por config-change sin recreate) y el `OnLayoutChangeListener`
   del renderer (`container.layoutDirection`).
2. **Extra de sesión `rtl`** (`--ez rtl true`): fija
   `container.layoutDirection = LAYOUT_DIRECTION_RTL`. Es diagnóstico
   por sesión como `trace`/`now` — no persiste en prefs. Existe porque
   el dev option del sistema no es fiable en emuladores; ejerce el mismo
   camino (layoutDirection → `g_direction` → Yoga) que un locale RTL
   real. Sobrevive a `onConfigurationChanged` (un cambio de fontScale no
   des-espeja la sesión RTL).
3. **Runner**: el carril `rtl` aplica `force_rtl_direction` (donde
   funcione) **y** pasa el extra — la evidencia no depende de un toggle
   del sistema que el emulador puede ignorar.

## Por qué no…

- **`direction:"rtl"` por nodo desde JS**: ya existe y exige que la app
  declare RTL explícitamente; el requisito ambiental es que el *idioma
  del dispositivo* espeje sin que la app haga nada — igual que `dir=rtl`
  en `<html>` lo hereda todo el árbol CSS.
- **`View.LAYOUT_DIRECTION_RTL` en el shell sin tocar Yoga**: las vistas
  se posicionan con rects absolutas de Yoga — el flag de View solo
  afecta a widgets con start/end propios, el árbol seguiría LTR.
- **Espejar rects en Kotlin post-layout** (x' = parentW - x - w):
  funciona para posición pero no para el *contenido* de widgets
  (alineación de texto interna, drawables start/end) ni para los
  árboles de fila — la dirección en Yoga resuelve todo a la vez,
  incluidos `start`/`end` del estilo (ADR-0118).

## Consecuencias

- La paridad RTL pasa a ser verificable end-to-end: web (dir=rtl en
  `<html>`) ↔ Android (locale/dev-option/extra → misma dirección en
  Yoga). rtl@home: 157 → 0 divergentes; los residuales en
  ajustes/puerto son los ya fichados (label plegado, caja de lista).
- El firme de `JsBridge.setViewport` cambia (w,h,density,rtl) — ambas
  implementaciones (QuickJS/Hermes) y los cuatro call sites actualizados
  en el mismo PR. Es API interna del host, no wire — sin bump de
  NATIVE_ABI.
- El extra `rtl` es superficie de diagnóstico: un APK release no lo
  acepta porque va por el canal `dev` igual que `trace`/`now`.
