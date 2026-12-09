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

No hay media queries: el modelo es **breakpoint-signal + Taffy
(Flexbox L1 y CSS Grid Level 1)** detrás de `native/layout/elur_layout.h`
(ADR-0239). Se consume como cualquier signal — `computed` re-evalúa y el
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

El `style` de un documento corre en el mismo motor **Taffy** del host
(Web usa CSS nativo equivalente certificado contra Chromium), con
**Flexbox L1** (`flex`, `flexBasis`/`Grow`/`Shrink`, `flexWrap`, `<n>%`,
`min`/`max`, `aspectRatio`), **CSS Grid** (`display: "grid"`,
`gridTemplateColumns`/`Rows`, `fr`, `repeat(auto-fit, minmax(...))`,
`gridColumn`/`Row` con spans) y `columns` en `list`. La mayoría del
responsive se resuelve sin condicionales:

```json
{ "type": "column",
  "style": {
    "display": "grid",
    "gridTemplateColumns": "repeat(auto-fit, minmax(240px, 1fr))",
    "gap": 12
  },
  "children": [
    { "type": "card", "style": { "minHeight": 120 } },
    { "type": "card", "style": { "minHeight": 120 } },
    { "type": "card", "style": { "gridColumn": "1 / -1", "minHeight": 80 } }
  ]}
```

En móvil apila automáticamente en 1 columna; con ancho sobrante acomoda 2, 3 o más columnas idénticas en Web, Android, Linux y Windows. También sigue disponible `flexWrap: "wrap"` con `flexBasis`:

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

## En Elur Forma (`@elurjs/universal-ui`) — responsive de primera clase

El motor de diseño **Elur Forma** (`@elurjs/universal-ui`, catálogo firmado A2UI v1.0 `https://elur.dev/a2ui/catalogs/universal-ui/v1/catalog.json`) integra el responsive directamente en sus componentes y en el adaptador raíz A2UI (`createUniversalUiDesignAdapter`), usando los mismos breakpoints canónicos (`compact: 600`, `medium: 840`, `expanded: 1040`):

- **`ElurPage` (`buildPage`) y raíz adaptada:** envuelven la pantalla en un lienzo de ancho completo centrado a `maxWidth: 1040` en Desktop/Web (100% fluido en móvil) y garantizan margen inferior táctil (`paddingBottom >= 72` en Android/iOS) para scroll libre sobre la barra de gestos.
- **`ElurSplit` (`buildSplit`):** sin `viewportSignal` usa Taffy CSS Grid intrínseco (`repeat(auto-fit, minmax(326px, 1fr))`), apilando en 1 columna en móvil/Linux compacto (`<= 668px`, cero desborde desde `360px`) y dividiendo en 2 columnas equilibradas en tablet/desktop/web (`>= 700px`) sin signals JS; con `viewportSignal: "vw"` soporta ratios asimétricos (`"60/40"`, `"65/35"`, `"sidebar"`).
- **`ElurGrid` (`buildGrid`), `ElurStatGrid` (`buildStatGrid`) y `ElurFormGrid` (`buildFormGrid`):** grillas Taffy `auto-fit` / columnas fijas para tarjetas, KPIs (2×2 móvil → 4×1 desktop) y formularios.
- **`ElurNavigationShell` (`buildNavigationShell`):** alterna automáticamente entre BottomNav móvil (`< 840px`) y Sidebar fija de `240px` en Taffy Grid (`>= 840px`).

Todos estos componentes se descubren automáticamente vía MCP (`sdui_catalog` + `sdui_schema`). Consulta la especificación completa en [`DISENO-UNIVERSAL-UI-Y-ORACULO-TAFFY.md`](./DISENO-UNIVERSAL-UI-Y-ORACULO-TAFFY.md).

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
