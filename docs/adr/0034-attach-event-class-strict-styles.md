# ADR-0034 — `attach-event` con clase de entrega + estilos estrictos (DL_ABI v4, R4.6)

## Estado

Aceptado — 2026-09-20.

## Contexto

`EventBinding.class` (`"discrete" | "continuous"`) existe en el IR desde
v1 y `ui\`\`` lo asigna (`scroll`, `pan`, `input`, `hover` → continuous),
pero el campo **no viajaba en el wire**: `attach-event` codificaba solo
`id + event + handler`, así que el host no podía distinguir eventos
coalescibles de eventos con entrega garantizada y la política dependía
del nombre hardcodeado en cada backend.

Además, dos correcciones detectadas de R4.6 pendían:

- `STRICT_FLEXBOX_KEYS` existía pero **nunca validaba** — un typo de
  estilo viajaba silencioso al backend.
- `yogaSetStyle` ignoraba `isNum`: un valor string `"50%"` en una clave
  dimensional llegaba con `num=0` → la dimensión quedaba en 0 (los
  porcentajes reales estaban rotos en Android).

## Decisión

### 1. `attach-event` gana `u8 class` (DL_ABI v4)

```
op 9:  i32 id · str16 event · str16 handler · u8 class
       class: 0=discrete, 1=continuous
```

El reconciler lo emite desde `EventBinding.class` con default
`EVENT_DEFAULT_CLASS[event]`. Android lo decodifica y despacha los
payloads string de eventos continuos por `callHandlerWithStringCoalesced`
(latest-wins por frame); los discretos garantizan cada invocación. El
JSON lane lleva `"class":"continuous"` opcional (`optString`).

### 2. `strictStyles` en `ReconcilerOptions`

Punto único `emitStyle()`: en modo estricto, una clave fuera de
`STRICT_FLEXBOX_KEYS` se **elimina del op** con `console.warn` (una por
emisión). Default `false` = best-effort visual (el contrato vigente: el
layout nunca depende de una clave desconocida).

### 3. Yoga: dimensiones con `%` y `auto`

`yogaSetStyle` respeta `isNum`: con `isNum=false` parsea `"<n>%"` →
variantes `*Percent` (`WidthPercent`, `HeightPercent`, `Min/Max*Percent`,
`FlexBasisPercent`, `PositionPercent`, `PaddingPercent`, `MarginPercent`)
y `"auto"` → `*Auto` (width/height/flexBasis/margin). `gap` no tiene
variante percent en la API C de Yoga — string no porcentual se ignora.

## Matriz de capacidades (R4.6) — estado publicado

| Superficie | Web (DOM) | Android (Views+Yoga) | Nota |
| --- | --- | --- | --- |
| Flexbox completo | exacto | exacto | Yoga = mismo motor |
| Dimensiones `number` | exacto (px) | exacto (dp→px·density) | unidad lógica |
| Dimensiones `"%"`/`auto` | exacto | **exacto tras este ADR** | antes: 0 |
| `position:absolute`+edges | exacto | exacto | filas virtuales lo usan |
| `display:none` | exacto | exacto (YGDisplayNone+GONE) | |
| Colores `#rgb/a`/nombres | exacto | exacto (`Color.parseColor`) | |
| Tipografía (fontSize/…) | exacto | exacto + re-medida (R4.5) | `lineHeight` aprox. |
| `boxShadow` | exacto | aproximación (elevation+blur) | declarada |
| `objectFit` | exacto | exacto (scaleType) | |
| `overflow` | exacto | parcial (clip Children) | |
| Eventos discrete | exacto | exacto | `press/change/…` |
| Eventos continuous | exacto | exacto + coalescido | `scroll/pan/input/hover` |
| `scroll` payload `{y,vh}` | exacto | exacto (px/density) | ADR-0033 |
| `text-input` props | exacto | exacto | ADR-0021 |
| `canvas` | exacto (2d) | no soportado aún | |
| `platform-view` | placeholder div | módulo nativo | §6.2 |
| Worklets | rAF runner | Choreographer runner | ADR-0025 |

Modo estricto hoy cubre el vocabulario de estilos; la extensión a
props/eventos por backend queda como trabajo futuro (la tabla es la
referencia).

## Consecuencias

- `DL_ABI_VERSION` 3 → 4; los 3 encoders (JS, QJS, JSI) y el decoder
  Kotlin (validación + apply, ambos carriles) actualizados en lockstep.
- Los tests de layout de bytes actualizados (`class` byte tras handler).
- Android: `attachEvent(id, event, handler, continuous)` — `input`
  (EditText), `change` y `select` respetan la clase; `scroll` ya era
  coalescido por ADR-0033.
- Una app puede activar `strictStyles` en dev para detectar typos de
  estilo sin esperar al linter de Capa 7.
