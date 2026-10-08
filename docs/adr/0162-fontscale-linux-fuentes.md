# ADR-0162 — fontScale en Linux: fuente del factor y watch en vivo

Estado: implementado — medido en `visual-parity --linux --matrix`
(font-1.3 → 119/168 nodos cambiaron; font-2.0 → 146/168; carriles de
paridad intactos con factor normalizado a 1.0).

## Contexto

El contrato fontScale ya existe en Android (§1.4, `ElurFontScale`):
el `fontSize` del op es un **tamaño declarado** (semántica sp) que el
host multiplica por el factor vigente al resolver, y un cambio de
`font_scale` del sistema re-aplica el declarado, re-mide las hojas y
re-layout (`onConfigurationChanged` + `markAllMeasuredDirty`). El eje
corre como carril de respuesta del host (`axes:`) porque web no tiene
equivalente — no es comparación web↔nativo.

En Linux falta decidir de dónde sale el factor: hay un setting de
escritorio real (`org.gnome.desktop.interface text-scaling-factor` —
la preferencia a11y de GNOME), pero no existe fuera de GNOME ni es
controlable para la paridad.

## Decisión

**Orden de resolución**: `ELUR_FONT_SCALE` (env — override dev/paridad)
> `text-scaling-factor` de GSettings (GNOME) > 1.0. La semántica es
idéntica a Android: `font-size` se emite `declarado × factor` en el
CSS del nodo y la fórmula de medida `lines × lh × fontSizePx` usa el
px resuelto.

**Watch en vivo**: sin override, el host conecta
`changed::text-scaling-factor` y re-aplica el declarado sobre todos
los nodos con fontSize, marca dirty las hojas con measureFunc
(`yoga::markAllLeavesDirty`) y relayout — el camino equivalente a
`ElurFontScale.reapplyAll` + `onConfigurationChanged`.

**Normalización del runner**: `collectLinux` fija `ELUR_FONT_SCALE`
**siempre** — 1.0 en carriles de paridad (determinismo entre máquinas:
una estación con factor a11y ≠1 divergiría respecto a web igual que un
Android con `font_scale` ≠1), y el valor del eje en los carriles
`font-*`.

Alternativas descartadas:

- **Solo env**: ignora la preferencia a11y real del usuario en
  escritorio — el host dejaría de responder al setting del sistema
  (fallo a11y, lo que el carril `axes:` precisamente gatea).
- **Solo GSettings**: sin override la paridad queda a merced del
  escritorio donde corra (y no hay cómo fijarla en CI/dev).
- **gtk text-scaling automático**: confiar en que GTK escale los px de
  `font-size` por sí mismo — no lo hace sobre valores px absolutos del
  CSS del aplicador; el factor debe aplicarse a los números que se
  emiten, como en Android.

## Consecuencias

- `ElurBridge`/`--matrix` gana el eje fontScale en Linux: misma
  semántica sp, distinta fuente (settings de escritorio vs system
  settings Android) — el contrato de estilo se mantiene.
- El runner gana determinismo: todos los carriles corren con factor
  fijado; la máquina del usuario puede tener `text-scaling-factor`
  ≠1 (medido 0.9 aquí) sin romper la paridad.
- CI: smoke `ELUR_FONT_SCALE=2` — exige que el rect de un texto
  conocido difiera del baseline 1.0 (respuesta del host).
