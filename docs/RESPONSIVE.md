# Responsive — viewport, breakpoints y documentos

Modelo de adaptación a tamaño de pantalla en código compilado y en
superficies SDUI/A2UI. Verificado contra `src/runtime/environment.ts`,
`src/ir/schema.ts` y el handshake `src/sdui/profile.ts` (2026-11).

## En el código — signals de entorno

Tres signals DOM-free (funcionan igual en web, Android, Linux y
Windows) que el host actualiza en resize, rotación, teclado y a11y:

| Signal | Contenido |
| --- | --- |
| `viewport` | `{width, height, breakpoint, fontScale}` — breakpoints **fijos**: compact <600, medium <840, expanded ≥840 (`breakpointOfWidth`) |
| `windowInsets` | `{top, right, bottom, left, imeBottom}` — safe-area + altura del teclado |
| `reducedMotion` | `boolean` — preferencia de sistema de reducir movimiento |

No hay media queries: el modelo es **breakpoint-signal + Yoga
flexbox**. Se consume como cualquier signal — `computed` re-evalúa y el
reconciler repinta:

```ts
import { viewport, windowInsets, computed } from "@elurjs/universal";

const cols = computed(() =>
    viewport.value.breakpoint === "expanded" ? 3
    : viewport.value.breakpoint === "medium" ? 2 : 1);

ui`
    <column style=${{ paddingTop: windowInsets.value.top + 12 }}>
        <list columns=${cols} … />
        ${() => viewport.value.width >= 840 ? sidebar() : null}
    </column>
`;
```

Bifurcación por SO: `Platform.select({android, web, …})`.

## En documentos SDUI — intrínseco (el caso común)

El `style` de un documento corre en el mismo Yoga del host, con `flex`,
`flexBasis`/`Grow`/`Shrink`, `flexWrap`, `<n>%` en `width`/`height`,
`min`/`max`, `aspectRatio` y `columns` en `list`. La mayoría del
responsive se resuelve sin condicionales:

```json
{ "type": "row",
  "style": { "flexWrap": "wrap", "gap": 12 },
  "children": [
    { "type": "card", "style": { "flexBasis": "45%", "flexGrow": 1, "minWidth": 280 } }
  ]}
```

En móvil apila; con ancho sobrante acomoda dos o más por fila.

## En documentos — responsive estructural

Cuando el layout cambia de forma (no solo de medida), el doc declara
signals `vw`/`vh` y el shell se las alimenta (**el scaffold
`elur create --template sdui` ya lo trae cableado de fábrica** tanto en
SDUI como en A2UI):

```json
"signals": { "vw": 390, "vh": 844 },
"doc": { "root": {
    "when": { "gte": [{ "ref": "vw" }, 840] },
    "then": { "type": "row", "style": { "flex": 1 }, "children": [/* 2 columnas */] },
    "else": { "type": "column", "style": { "flex": 1 }, "children": [/* apilado */] }
}}
```

Para tres o más tramos por clave discreta, usa el wrapper `switch` con
`cases`/`default` (mutuamente excluyente con `when`, y sin `type` en el
wrapper):

```json
{
    "switch": {
        "if": [{ "gte": [{ "ref": "vw" }, 840] }, "expanded",
            { "if": [{ "gte": [{ "ref": "vw" }, 600] }, "medium", "compact"] }]
    },
    "cases": {
        "expanded": { "type": "row", "style": { "flex": 1 }, "children": [] },
        "medium":   { "type": "column", "style": { "flex": 1 }, "children": [] }
    },
    "default": { "type": "column", "style": { "flex": 1 }, "children": [] }
}
```

```ts
// En un shell propio (ya incluido en --template sdui):
effect(() => {
    const { width, height } = viewport.value;
    if (mounted.signals.vw) mounted.signals.vw.value = width;
    if (mounted.signals.vh) mounted.signals.vh.value = height;
});
// En A2UI, el equivalente sobre mountA2uiSurface:
// activeSurface.apply({ updateDataModel:
//     { surfaceId: activeSurface.surfaceId, path: "/vw", value: viewport.value.width }});
```

Cada resize re-escribe la signal → `when`/`switch`/Expr (`gte`/`lt`/
`gt`/`lte`) reevalúan → la superficie se reestructura sola, sin
republicar el documento.

## Limitaciones (declaradas)

- **El handshake `profile` solo lleva `platform`/`ir`/`sdui`/
  `manifest`** (`src/sdui/profile.ts`) — el gateway no conoce el tamaño
  de pantalla del cliente. Sirve docs distintos por plataforma
  (`applyPlatformFallbacks`), no por ancho. Para variantes por tamaño:
  el mecanismo de signals de arriba, o doc names distintos que el
  código pide.
- **Breakpoints fijos** — `breakpointOfWidth` no es configurable; para
  umbrales propios usa `viewport.value.width` directo.
- **Sin container queries** — la adaptación es por viewport, no por
  tamaño del contenedor padre.
- Los `ref` de `Expr` en un doc solo ven signals/dataModel del propio
  documento — el entorno entra siempre por el puente de código.
