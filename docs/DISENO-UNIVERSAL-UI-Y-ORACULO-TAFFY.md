# Elur Forma (`@elurjs/universal-ui`) — Especificación Completa del Motor de Diseño Responsive Universal, Explotación de Taffy 0.14 y Superpoderes del Oráculo

> **Estado:** Implementado en lockstep **`v0.6.0`**  
> **Nombre del motor de diseño:** **Elur Forma** (`DESIGN_ENGINE_NAME = "Elur Forma"`)  
> **Paquete oficial:** `@elurjs/universal-ui` (`packages/universal-ui/`)  
> **Catálogo firmado A2UI v1.0:** `https://elur.dev/a2ui/catalogs/universal-ui/v1/catalog.json` (22 componentes + adaptación no-invasiva de los 16 de Google A2UI)  
> **Plataformas objetivo:** iOS, Android, Web, Linux (GTK4 + Cairo), Windows  
> **Estándares externos respetados sin modificación:** Google A2UI (`v0.9` / `v0.9.1` / `v1.0`), WCAG 2.1 AA, CSS Grid Level 1, Flexbox L1  
> **Alineado con:** ADR-0101 (`__ELUR_PLATFORM__`), ADR-0127 (herencia tipográfica), ADR-0131 (`ElurBoxDrawable`), ADR-0132 / ADR-0141 (`createTheme` + SSR cookie), ADR-0140 (`lineHeight` unitless), ADR-0182 (SDUI `lower.ts`), ADR-0205 (`primitives/`), ADR-0231 (`wasmOracle.ts`), ADR-0233 (`SignedCatalogManifest`), ADR-0239 (`elur_layout.h` / Taffy 0.14)

---

## 1. Diagnóstico Técnico Real y Motivación

### 1.1 Por qué hoy una app en Flutter / Jetpack Compose / React Native luce mejor que una app en Elur Universal

Al auditar el código fuente real de `elur-universal` (hasta `v0.5.11`), el diagnóstico es inequívoco: **la limitación no está en la arquitectura del motor de render ni en el motor de layout, sino en la ausencia de un Design System oficial y en el lowering visual mínimo de A2UI**.

1. **Lo que el motor de Elur YA soporta hoy bajo el capó:**
   - **Layout de primer nivel (`native/layout/elur_layout.h` + `native/layout-taffy/`):** Taffy 0.14 compilado tanto en hosts nativos como en WASM (`layout_oracle.wasm`, ~422 KB, `< 1 ms`) con **Flexbox L1**, **CSS Grid Level 1** (`repeat(auto-fit, minmax(...))`, `fr`, `span`), **propiedades lógicas + RTL**, `display: "contents"`, `aspectRatio`, `elur_layout_set_baseline` y `elur_layout_get_content_size`.
   - **Pintado avanzado en Android (`targets/android/.../ElurBoxDrawable.kt` y `ElurRenderer.kt`):** gradientes lineales con ángulos CSS (`LinearGradientSpec`), radios independientes por esquina (`cornerRadii`), bordes independientes por lado (`borderW`/`borderC`), `fontFamily` (`ElurFontRegistry.kt`), `letterSpacing`, `lineHeight`, `boxShadow` → `elevation`, `opacity`, transformaciones (`scaleX/Y`, `translateX/Y`, `rotate`) y `StateListAnimator`.
   - **Temas reactivos DOM-free (`src/style/theme.ts`):** `createTheme` con signals por token, seguimiento del esquema del SO (`systemColorScheme`), persistencia en `kv` y cookie SSR sin flash.
   - **Detección de plataforma en compilación (`src/platform.ts`):** `__ELUR_PLATFORM__` con `Platform.select(...)` y dead-code elimination real en build-time para `android`, `ios`, `linux`, `windows`, `web` y `desktop`.
   - **Oráculo con contraste WCAG 2.1 AA ya implementado (`src/sdui/oracle.ts`):** `contrastRatio` con composición alfa, detección de `overflow`, `overlap`, `text-truncated`, `text-cramped`, `touch-target`, `label` y `legibility`.

2. **Las causas reales por las que hoy las apps lucen como wireframes básicos:**
   - **Sin Design System por defecto (`@elurjs/universal-ui`):** Flutter y Jetpack Compose regalan Material 3 completo desde la línea 1 (escala tipográfica, superficies tonales, elevaciones, ripples, indicadores animados, densidad calibrada). En Elur hoy cada pantalla empieza desde cero sin tokens ni componentes estilizados.
   - **Lowering mínimo en `src/sdui/a2ui.ts`:**
     - Todos los `Button` bajan idénticos (`backgroundColor: thm.accent, borderRadius: 999`, líneas 1578–1583) sin jerarquía visual ni feedback táctil.
     - `Tabs` (líneas 1771–1790) renderiza botones de texto plano sin **ningún indicador visual de pestaña activa** (`selected` solo va a accesibilidad).
     - `Card` (líneas 1547–1552) baja como caja plana sin profundidad ni variantes (`elevated`, `outlined`, `subtle`).
     - `Icon` (líneas 2058–2104) se baja a `<Text>` con caracteres Unicode (`ICON_GLYPHS[rawName] ?? "■"` y `"◆"` para `svgPath`) en lugar de vectores nítidos.
     - El catálogo básico A2UI de Google tiene solo 16 tipos (sin `Badge`, `StatCard`, `ListItem`, `AppBar`, `BottomNav`, `Switch`, `ProgressBar`, `Avatar`, `BottomSheet`, `Toast`, `Skeleton`, `EmptyState`).
   - **Infrautilización de Taffy 0.14:** las apps y adaptadores siguen armando rejillas manuales con `Row`+`Column` en vez de explotar CSS Grid, propiedades lógicas RTL, `aspectRatio`, `display: "contents"`, `baseline` y `contentSize`.
   - **Primitivas visuales faltantes en el IR portable:** todavía faltan primitiva vectorial (`vector`/`icon`), estados interactivos declarativos (`pressed`/`hovered`/`focused`/`disabled`), sombras estructuradas homogéneas en los 5 targets, `maxLines`/`ellipsize`/`tabularNums` uniformes y `safeArea` declarativo.

---

### 1.2 Invariantes Arquitectónicos Obligatorios

1. **A2UI (estándar de Google `v0.9` / `v1.0`) es intocable:**
   - No se modifica el protocolo wire, ni se inventan propiedades no estándar dentro de `https://a2ui.org/specification/.../basic/catalog.json`.
   - Todo el sistema de diseño, variantes, tokens, layouts Taffy y componentes ricos pertenece a **nuestro SDUI (`RichNode` / `lower.ts`) + `@elurjs/universal-ui`**.
   - Encima de A2UI se aplican estrictamente **dos capas no-invasivas**:
     - **Nivel A (`A2uiDesignAdapter`):** capa de presentación del lado de Elur que embellece automáticamente los 16 componentes estándar de Google al traducirlos a `RichNode`.
     - **Nivel B (`SignedCatalogManifest` `universal-ui/v1`):** catálogo custom firmado con Ed25519 usando el mecanismo oficial de extensibilidad `catalogId` de A2UI v1.0 (`src/sdui/customCatalog.ts`), con `fallback` declarativo obligatorio para clientes que no lo soporten.
2. **Design System verdaderamente multiplataforma (iOS + Android + Web + Linux + Windows):**
   - No se ata a Material 3 ni a Cupertino. Adopta **"Neutral en estética, nativo en ergonomía"**: una identidad limpia y coherente en los 5 targets por defecto (`preset: "elur"`), con ergonomía adaptada a cada SO en build-time (`__ELUR_PLATFORM__`) y un preset opcional (`preset: "adaptive"`) para equipos que prefieran look nativo estricto de cada SO.
3. **Taffy 0.14 como motor estructural de primera clase:**
   - Todos los componentes compuestos de `@elurjs/universal-ui` se construyen sobre CSS Grid Level 1, propiedades lógicas + RTL, `display: "contents"`, `aspectRatio`, `baseline` y `contentSize`.
4. **Oráculo 100% retrocompatible y más poderoso:**
   - Ninguna regla, formato o test existente de `src/sdui/oracle.ts`, `src/sdui/wasmOracle.ts` o `native/layout-taffy/src/oracle.rs` se rompe.
   - Todas las extensiones son aditivas, deterministas, `< 3 ms` in-process en WASM, y añaden validación geométrica interna, `SafeArea`, `fontScale` (Dynamic Type), paridad `RTL`, conciencia de capas `position: "absolute"`, ergonomía táctil y coherencia visual (`sdui.design.*`).

---

## 2. Arquitectura en 4 Capas y Estructura de `@elurjs/universal-ui`

### 2.1 Diagrama de Capas y Bucle MCP / Oráculo

```mermaid
flowchart TD
    A2UI["A2UI Estándar de Google (v0.9 / v1.0 Intocable)"] --> Adapter["Capa de Presentación (A2uiDesignAdapter)"]
    SignedCat["Catálogo Firmado A2UI v1.0 (universal-ui/v1 via customCatalog.ts)"] --> Adapter
    MCP["Agentes MCP / Backends SDUI"] --> A2UI
    MCP --> ElurSDUI["Elur SDUI Nativo (RichNode + lower.ts)"]
    Apps["Apps Elur Directas (@elurjs/universal-ui)"] --> ElurSDUI
    Adapter --> ElurSDUI

    ElurSDUI --> UUI["@elurjs/universal-ui (Tokens + Presets + 18 Componentes Taffy + Iconos Vectoriales)"]
    UUI --> Oracle["Oráculo Taffy 0.14 WASM (Multi-Viewport + SafeArea + FontScale + RTL + Contrast + Design)"]
    Oracle -- "Diagnósticos accionables (inspect -> fix -> publish)" --> MCP
    UUI --> Erg["Adaptación Ergonómica en Build-Time (__ELUR_PLATFORM__)"]

    Erg --> IOS["iOS (SF Pro, SafeArea, CALayer, Opacity/Scale/Haptics)"]
    Erg --> AND["Android (Roboto, SafeArea, Elevation/Ripple/Scale)"]
    Erg --> WEB["Web (Inter/System, Hover/Focus Ring, CSS Box-Shadow)"]
    Erg --> LIN["Linux GTK4 (Adwaita/Cantarell, Hover/Focus, Densidad Desktop)"]
    Erg --> WIN["Windows (Segoe UI, Hover/Focus, Densidad Desktop)"]
```

### 2.2 Estructura de Paquete (`packages/universal-ui/`)

```text
packages/universal-ui/
├── package.json                  # name: "@elurjs/universal-ui", lockstep con el monorepo
├── src/
│   ├── index.ts                  # Export principal (DOM-free)
│   ├── tokens/
│   │   ├── palette.ts            # Paletas semánticas light/dark + derivación WCAG de marca
│   │   ├── typography.ts         # Escala tipográfica (display..mono) + stacks por SO
│   │   ├── scale.ts              # Ritmo 4pt, radios, elevación, z-index, motion
│   │   └── presets.ts            # Preset "elur" (default neutral) y "adaptive" (por SO)
│   ├── ergonomics/
│   │   └── platform.ts           # Platform.select(...) en build-time (5 targets)
│   ├── icons/
│   │   ├── pack.ts               # ~120 iconos vectoriales semánticos (viewBox 0 0 24 24)
│   │   └── a2uiMap.ts            # Mapeo 1:1 de nombres estándar de A2UI Icon → pack vectorial
│   ├── components/
│   │   ├── base/                 # Button, Card, Tabs, Text, TextField, Icon
│   │   ├── data/                 # Badge, Chip, StatCard, StatGrid, ListItem, Avatar
│   │   ├── feedback/             # ProgressBar, Spinner, Skeleton, Toast, EmptyState
│   │   ├── forms/                # Switch, FormGrid
│   │   └── navigation/           # AppBar, NavigationShell (BottomNav/Rail), BottomSheet, Dialog
│   ├── sdui/
│   │   ├── builders.ts           # Constructores RichNode puros (cliente + servidor)
│   │   └── catalog.ts            # Definición de esquemas, allowedParents/Children y fallbacks
│   └── a2ui/
│       ├── designAdapter.ts      # Nivel A: A2uiDesignAdapter (embellece A2UI básico puro)
│       └── signedManifest.ts     # Nivel B: SignedCatalogManifest universal-ui/v1 (Ed25519)
└── tests/
    ├── tokens-contrast.test.ts   # Certifica WCAG AA en todos los pares token light/dark
    ├── taffy-layouts.test.ts     # Verifica todos los componentes en Taffy WASM (LTR/RTL/Scale)
    ├── a2ui-adapter.test.ts      # Certifica paridad A2UI v0.9/v1.0 sin mutar el estándar
    └── oracle-rules.test.ts      # Pruebas de las nuevas reglas del Oráculo
```

---

## 3. Explotación al Máximo de Taffy 0.14 (`elur_layout.h` + `layout-taffy`)

Al auditar `native/layout/elur_layout.h` y `native/layout-taffy/src/style.rs`, el motor Taffy 0.14 de Elur ya expone seis capacidades estructurales de nivel navegador moderno que rara vez se ven juntas en un motor cross-platform nativo. `@elurjs/universal-ui` las convierte en su columna vertebral:

### 3.1 CSS Grid Level 1 Nativo (`display: "grid"`)

Ya soportado 1:1 en `style.rs` (`grid_template_columns`, `grid_template_rows`, `grid_auto_columns`, `grid_auto_rows`, `grid_auto_flow`, `grid_column`, `grid_row`, `justify_items`, `justify_self`) y validado por `oracle.rs`:

| Patrón UI | Enfoque antiguo (frágil) | Enfoque `@elurjs/universal-ui` con Taffy Grid |
|---|---|---|
| **KPIs / Dashboards (`StatGrid`, `BentoGrid`)** | Filas manuales `<Row>[Card, Card]</Row>` que se deforman en tablet/desktop o se aprietan en móvil pequeño | `display: "grid"`, `gridTemplateColumns: "repeat(auto-fit, minmax(156px, 1fr))"`, `gap: 12`. Acomoda automáticamente 2 cols en móvil, 3–4 en tablet/desktop sin condicionales, con soporte de destacados `gridColumn: "1 / -1"` |
| **Filas de lista (`ListItem`)** | `<Row>` con texto largo empujando badges fuera de pantalla o violando `sdui.oracle.flexstrict` | `display: "grid"`, `gridTemplateColumns: "auto minmax(0, 1fr) auto"`, `alignItems: "center"`, `gap: 12`. La columna central `minmax(0, 1fr)` encoge garantizadamente sin empujar jamás al `leading` ni al `trailing` |
| **Tabs segmentados (`Tabs`)** | `<Row>` con botones de anchura desigual según el largo del texto | `display: "grid"`, `gridTemplateColumns: "repeat(N, minmax(0, 1fr))"`, `gap: 4`. Todas las pestañas miden exactamente lo mismo al sub-píxel |
| **AppShell responsivo (`NavigationShell`)** | Árboles anidados de `Row`/`Column` con alturas frágiles | `display: "grid"`, `gridTemplateColumns: "240px minmax(0, 1fr)"`, `gridTemplateRows: "56px minmax(0, 1fr)"` en desktop (`vw >= 840`), con header en `gridColumn: "1 / -1"` (patrón ya certificado en `oracle.rs:169`) |
| **Formularios multi-columna (`FormGrid`)** | Inputs estirados a 1200px en desktop | `display: "grid"`, `gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))"`, `gap: 16`, con campos de ancho completo usando `gridColumn: "1 / -1"` |

#### Ejemplo concreto de `StatGrid` + `ListItem` en `RichNode` (100% compatible con Taffy 0.14)

```json
{
  "type": "column",
  "style": {
    "display": "grid",
    "gridTemplateColumns": "repeat(auto-fit, minmax(156px, 1fr))",
    "gap": 12
  },
  "children": [
    { "id": "kpi-open", "type": "column", "style": { "padding": 16, "borderRadius": 12 } },
    { "id": "kpi-crit", "type": "column", "style": { "padding": 16, "borderRadius": 12 } },
    { "id": "kpi-res",  "type": "column", "style": { "padding": 16, "borderRadius": 12 } },
    { "id": "kpi-bud",  "type": "column", "style": { "padding": 16, "borderRadius": 12 } },
    {
      "id": "featured-banner",
      "type": "column",
      "style": { "gridColumn": "1 / -1", "padding": 16, "borderRadius": 12 }
    }
  ]
}
```

```json
{
  "id": "order-row-fp101",
  "type": "row",
  "style": {
    "display": "grid",
    "gridTemplateColumns": "auto minmax(0, 1fr) auto",
    "alignItems": "center",
    "gap": 12,
    "paddingInline": 16,
    "paddingBlock": 12
  },
  "children": [
    { "id": "fp101-icon", "type": "icon", "style": { "width": 36, "height": 36, "aspectRatio": 1 } },
    {
      "id": "fp101-body",
      "type": "column",
      "style": { "minWidth": 0, "gap": 2 },
      "children": [
        { "type": "text", "text": "FP-101 · Sobrecarga en transformador T4", "props": { "maxLines": 1 } },
        { "type": "text", "text": "Subestación Norte · Camila R. · $1,850", "props": { "maxLines": 1 } }
      ]
    },
    { "id": "fp101-badge", "type": "row", "style": { "paddingInline": 10, "paddingBlock": 4, "borderRadius": 999 } }
  ]
}
```

### 3.2 Propiedades Lógicas + RTL Nativo (`LogicalEdges`)

En `native/layout-taffy/src/style.rs` (líneas 80–192), `LogicalEdges` ya implementa la precedencia CSS exacta (`Start/End > Left/Right > Horizontal/Vertical > All`) y resuelve automáticamente al invertir `rtl: true`:
- **Norma interna de `@elurjs/universal-ui`:** ningún componente del paquete declara `paddingLeft`/`paddingRight`, `marginLeft`/`marginRight`, `borderLeftWidth` o `left`/`right` físicos para flujo de texto. Siempre se usan:
  - `paddingInline`, `paddingBlock`, `paddingInlineStart`, `paddingInlineEnd`
  - `marginInline`, `marginBlock`, `marginInlineStart`, `marginInlineEnd`
  - `borderInlineStartWidth`, `borderInlineStartColor` (ej. acento lateral de alertas/cards)
  - `insetInlineStart`, `insetInlineEnd` (ej. badge en esquina superior-final de un avatar)
- **Ganancia directa:** cualquier app construida con `@elurjs/universal-ui` soporta árabe, hebreo y persa (RTL) de fábrica en iOS, Android, Web, Linux y Windows, y el Oráculo puede certificarlo en `< 1 ms` ejecutando `layout root W H rtl`.

### 3.3 `display: "contents"` (Hoisting Transparente)

`elur_layout.h` (línea 52) soporta hoisting transparente para `display: "contents"`:
- Los wrappers de contexto de `@elurjs/universal-ui` (`ThemeProvider`, `SurfaceGate`, `PermissionBoundary`, fragmentos condicionales `when`/`switch`) emiten `display: "contents"` cuando no necesitan pintar caja propia.
- Sus hijos participan directamente como celdas del `display: "grid"` o `gap` del contenedor padre, sin crear nodos fantasma ni duplicar márgenes.

### 3.4 `aspectRatio`, `min/max` y Contenedor Óptimo de Lectura

- **`aspectRatio` nativo (`style.rs:212`):**
  - `Avatar`: `width: 40, aspectRatio: 1, borderRadius: 9999`.
  - Previsualización de foto de cámara/evidencia: `width: "100%", aspectRatio: 16 / 9, borderRadius: 12`.
  - `Skeleton` multimedia: mantiene exactamente la geometría final antes de que llegue la imagen → **cero layout shift (CLS = 0)**.
- **Límites de lectura en desktop:**
  - Contenedor `PageContainer`: `width: "100%", maxWidth: 960, marginInline: "auto", paddingInline: 16`. Evita que una pantalla móvil estirada a `1280px` produzca botones de 1200px de ancho y líneas de texto ilegibles.

### 3.5 `position: "absolute"` + `inset` para Capas Declarativas

- `StatusDot` sobre `Avatar` (`position: "absolute", bottom: 0, insetInlineEnd: 0`).
- `Badge` numérico sobre `Icon` (`position: "absolute", top: -4, insetInlineEnd: -6`).
- `Scrim` de `BottomSheet`/`Dialog` (`position: "absolute", inset: 0`).
- `Toast` flotante (`position: "absolute", bottom: 16, insetInline: 16`).
- Todos medidos exactamente por Taffy y distinguidos por el Oráculo de solapes accidentales de flujo (§9.3).

### 3.6 `elur_layout_set_baseline` y `elur_layout_get_content_size`

Dos APIs que **ya existen en `elur_layout.h`** (líneas 83 y 96) y potencian directamente el acabado visual y la validación:
1. **`elur_layout_set_baseline` (`alignItems: "baseline"`):** alinea un KPI grande (`$4,480` en `30px`) con su sufijo (`USD` en `13px`) o delta (`+8.4%`) sobre la línea base tipográfica exacta, en lugar de dejarlos "flotando" desalineados por el centro o el borde superior.
2. **`elur_layout_get_content_size`:** expone el área real ocupada por los hijos dentro de un contenedor, permitiendo tanto al scroll nativo como al Oráculo detectar contenido recortado invisible (`clipped-by-parent`) dentro de tarjetas o celdas Grid.

---

## 4. Sistema de Tokens Semánticos Universal (`@elurjs/universal-ui/tokens`)

Construido sobre `createTheme` (`src/style/theme.ts`), con soporte reactivo para `light`, `dark`, `initial: "system"`, persistencia en `kv` y cookie SSR sin destello (ADR-0141).

### 4.1 Tabla Completa de Tokens de Color (`light` y `dark`)

| Categoría | Token | Default `light` | Default `dark` | Contraste objetivo y uso |
|---|---|---|---|---|
| **Superficies** | `bg.canvas` | `#F8FAFC` | `#090D16` | Fondo base de pantalla (contraste suave con `bg.surface`) |
| | `bg.surface` | `#FFFFFF` | `#111827` | Cards, paneles, contenedores de sección |
| | `bg.surfaceElevated` | `#FFFFFF` | `#182235` | Modales, bottom sheets, menús, popovers, pill activa de tab |
| | `bg.surfaceSubtle` | `#F1F5F9` | `#1E293B` | Inputs, riel de `Tabs segmented`, chips neutros, hover sutil |
| | `bg.surfaceMuted` | `#E2E8F0` | `#273449` | Skeletons, tracks inactivos de `Switch`/`ProgressBar` |
| | `bg.scrim` | `rgba(15,23,42,0.45)` | `rgba(0,0,0,0.68)` | Fondo tras modales y sheets |
| **Bordes** | `border.subtle` | `#E2E8F0` | `rgba(148,163,184,0.16)` | Cards, divisores, inputs en reposo |
| | `border.strong` | `#CBD5E1` | `rgba(148,163,184,0.32)` | Botones `outline`, inputs en hover |
| | `border.focus` | `#2563EB` | `#60A5FA` | Anillo de foco accesible (`>= 3:1` WCAG 1.4.11) |
| **Texto** | `text.primary` | `#0F172A` | `#F8FAFC` | Títulos y lectura principal (`> 14:1` sobre `bg.surface`) |
| | `text.secondary` | `#475569` | `#94A3B8` | Subtítulos, metadatos, labels (`> 6:1` sobre `bg.surface`) |
| | `text.muted` | `#64748B` | `#64748B` | Placeholders, timestamps (`>= 4.5:1` sobre `bg.surface` en light) |
| | `text.disabled` | `#94A3B8` | `#475569` | Texto en controles deshabilitados |
| | `text.onAccent` | `#FFFFFF` | `#FFFFFF` | Calculado dinámicamente para garantizar `>= 4.5:1` |
| **Acento** | `accent.solid` | `#2563EB` | `#3B82F6` | Acción primaria única por sección/vista |
| | `accent.hover` | `#1D4ED8` | `#2563EB` | Hover / pressed de botón `primary` |
| | `accent.soft` | `rgba(37,99,235,0.10)` | `rgba(59,130,246,0.18)` | Botones `tonal`, badges de acento, selección suave |
| | `accent.border` | `rgba(37,99,235,0.28)` | `rgba(96,165,250,0.35)` | Borde de elementos seleccionados o resaltados |
| | `accent.text` | `#1D4ED8` | `#93C5FD` | Texto en botones `tonal`/`ghost`, tabs underline activos |
| **Success** | `tone.success.solid` | `#16A34A` | `#22C55E` | Confirmaciones, `Switch` activo opcional |
| | `tone.success.soft` | `rgba(22,163,74,0.12)` | `rgba(34,197,94,0.18)` | Fondo de badge `granted` / `RESUELTA` |
| | `tone.success.text` | `#15803D` | `#86EFAC` | Texto legible sobre `tone.success.soft` |
| **Warning** | `tone.warning.solid` | `#D97706` | `#F59E0B` | Alertas, prioridad alta |
| | `tone.warning.soft` | `rgba(217,119,6,0.12)` | `rgba(245,158,11,0.18)` | Fondo de badge `ALTA` / `PENDIENTE` |
| | `tone.warning.text` | `#B45309` | `#FCD34D` | Texto legible sobre `tone.warning.soft` |
| **Danger** | `tone.danger.solid` | `#DC2626` | `#EF4444` | Botón `danger`, acciones destructivas |
| | `tone.danger.soft` | `rgba(220,38,38,0.12)` | `rgba(239,68,68,0.18)` | Fondo de badge `CRÍTICA` / `DENIED` / banner error |
| | `tone.danger.text` | `#B91C1C` | `#FCA5A5` | Texto legible sobre `tone.danger.soft` |
| **Info** | `tone.info.solid` | `#0284C7` | `#38BDF8` | Indicadores de sincronización y avisos |
| | `tone.info.soft` | `rgba(2,132,199,0.12)` | `rgba(56,189,248,0.18)` | Fondo de badge `EN CURSO` / `MCP` |
| | `tone.info.text` | `#0369A1` | `#7DD3FC` | Texto legible sobre `tone.info.soft` |

#### Derivación automática de color de marca (`deriveAccentTokens`)
Cuando una app o una superficie A2UI/SDUI solo define `accentColor` (ej. `#7C3AED` o `#0F766E`):
1. `accent.solid`: el color provisto (ajustado en luminosidad en `dark` si su contraste contra `bg.surface` cae por debajo de `3.0:1`).
2. `text.onAccent`: elige `#FFFFFF` o `#0F172A` maximizando `contrastRatio` (WCAG 2.1, `src/sdui/oracle.ts:646`).
3. `accent.hover`: oscurece ~10% en `light` o aclara ~8% en `dark`.
4. `accent.soft`: aplica alfa `0.10` (`light`) o `0.18` (`dark`).
5. `accent.text`: garantiza `>= 4.5:1` compuesto sobre `bg.surface` + `accent.soft`.

### 4.2 Escala Tipográfica Completa

| Rol | `fontSize` | `lineHeight` (ADR-0140 unitless) | `fontWeight` | `letterSpacing` | `tabularNums` | Uso típico |
|---|---|---|---|---|---|---|
| `display` | `30` | `1.2` (`~36pt`) | `700` | `-0.6` | `true` | KPIs principales, saldos, métricas hero |
| `h1` | `24` | `1.25` (`~30pt`) | `700` | `-0.4` | `false` | Título principal de pantalla (`AppBar` large / header) |
| `h2` | `19` | `1.3` (`~25pt`) | `600` | `-0.2` | `false` | Encabezado de sección o modal |
| `h3` | `17` | `1.35` (`~23pt`) | `600` | `-0.15` | `false` | Subsección o grupo de controles |
| `title` | `16` | `1.35` (`~22pt`) | `600` | `-0.1` | `false` | Título de `Card` o `ListItem` |
| `body` | `15` | `1.45` (`~22pt`) | `400` | `0` | `false` | Cuerpo de lectura principal |
| `bodySm` | `13` | `1.4` (`~18pt`) | `400` | `0` | `false` | Subtítulos de filas, descripciones secundarias |
| `label` | `13` | `1.35` (`~18pt`) | `600` | `0.1` | `false` | Botones, tabs, badges, labels de formulario |
| `caption` | `12` | `1.35` (`~16pt`) | `500` | `0.2` | `true` | Footers, ayudas, contadores, timestamps |
| `mono` | `13` | `1.4` (`~18pt`) | `500` | `0` | `true` | Códigos (`FP-101`), coordenadas GPS, hashes Ed25519 |

### 4.3 Ritmo Espacial, Radios, Elevación, Z-Index y Motion

- **Escala de espaciado (grilla estricta 4pt):** `space.0 = 0`, `space.1 = 4`, `space.2 = 8`, `space.3 = 12`, `space.4 = 16`, `space.5 = 20`, `space.6 = 24`, `space.8 = 32`, `space.10 = 40`.
- **Escala de radios:** `radius.none = 0`, `radius.xs = 6`, `radius.sm = 8`, `radius.md = 12`, `radius.lg = 16`, `radius.xl = 20`, `radius.full = 9999`.
- **Escala de elevación (`shadow`):**
  - `none`: sin sombra; separación únicamente mediante `border.subtle`.
  - `sm`: tarjetas y pill activa de tab (`y: 1, blur: 3, alpha: 0.06` en `light`; `border.subtle` + elevación mínima en `dark`).
  - `md`: cards interactivas, popovers, dropdowns (`y: 4, blur: 12, alpha: 0.10`).
  - `lg`: modales, bottom sheets, toasts (`y: 12, blur: 28, alpha: 0.16`).
- **Capas `zIndex` semánticas:** `base: 0`, `sticky: 10`, `dropdown: 20`, `overlay: 30`, `modal: 40`, `toast: 50`.
- **Tokens de Motion:**
  - `duration.fast = 120` ms (press, hover, focus ring, switch).
  - `duration.normal = 220` ms (cambio de tab, badges, dropdown).
  - `duration.slow = 320` ms (modal, bottom sheet, transición de ruta).
  - `pressScale = 0.98` (móvil) / `0.99` (desktop).
  - **Regla de accesibilidad:** si `reducedMotion.value === true` (`docs/RESPONSIVE.md`), todas las duraciones caen a `0` ms y las escalas/desplazamientos se sustituyen por cambios de opacidad o instantáneos.

### 4.4 Presets Intercambiables sobre el Mismo Contrato

| Aspecto | `preset: "elur"` *(default)* | `preset: "adaptive"` *(opcional por SO)* |
|---|---|---|
| **Objetivo** | Identidad limpia, contemporánea y consistente en los 5 targets (estilo Linear / Stripe) | Adherencia más cercana a las guías visuales de cada SO sin reescribir la app |
| **Radios de `Button`** | `10–12px` (`radius.md`) en todas las plataformas | iOS `12px` / Android `20px` (pill M3) / Linux `8px` / Windows `6px` |
| **Estilo default de `Tabs`** | `segmented` (pill elevada sobre `bg.surfaceSubtle`) | iOS `segmented` / Android `underline` / Desktop `underline` o `segmented` |
| **Elevación de `Card`** | `bg.surface` + `border.subtle` (1px) + `shadow: "sm"` | iOS agrupada sutil / Android tonal+elevation / Linux Adwaita card / Windows Fluent card |
| **Impacto en código / SDUI** | Ninguno — se cambia en un solo flag de configuración | Ninguno — el árbol `RichNode` / A2UI es idéntico |

---

## 5. Matriz Completa de Ergonomía Multiplataforma (`__ELUR_PLATFORM__`)

Resuelta en tiempo de compilación vía `Platform.select(...)` (`src/platform.ts`, ADR-0101), garantizando que las ramas de otras plataformas nunca viajan en el bundle final:

| Dimensión | iOS | Android | Web | Linux (GTK4) | Windows |
|---|---|---|---|---|---|
| **Tipografía default** | SF Pro (`-apple-system`) | Roboto | Inter / `system-ui` | Adwaita / Cantarell / Sans | Segoe UI Variable |
| **Tipografía `mono`** | SF Mono | Roboto Mono | JetBrains Mono / `ui-monospace` | Monospace | Cascadia Mono |
| **Target mínimo** | `44pt × 44pt` | `48dp × 48dp` | `38px` (pointer fine) / `44px` (coarse) | `38px` | `38px` |
| **Separación táctil mínima** | `>= 8pt` entre interactivos | `>= 8dp` entre interactivos | `>= 6px` (desktop) / `8px` (móvil) | `>= 6px` | `>= 6px` |
| **Feedback al presionar** | `opacity: 0.72` + `scale(0.98)` + haptic opcional | Ripple / highlight sutil + `scale(0.98)` | Darken suave + `scale(0.99)` | Darken suave + `scale(0.99)` | Darken suave + `scale(0.99)` |
| **Hover y foco de teclado** | Solo con trackpad/teclado externo | Solo con teclado externo | `:hover` + `:focus-visible` (ring 2px `border.focus`) + `cursor: pointer` | `:hover` + `:focus-visible` | `:hover` + `:focus-visible` |
| **Sombras** | `CALayer.shadow*` + `shadowPath` | `elevation` + `outlineAmbient/SpotShadowColor` (API 28+) + borde 1px en dark | `box-shadow` multicapa CSS | Soft shadow Cairo/CSS + borde 1px en dark | Direct2D shadow + borde 1px en dark |
| **SafeArea / Insets** | `windowInsets` (Notch, Dynamic Island, Home Indicator, IME) | `windowInsets` (StatusBar, Cutout, Gesture Nav Bar, IME) | `env(safe-area-inset-*)` en PWA/móvil | Window chrome insets | Window chrome insets |
| **Navegación primaria** | `BottomNav` (móvil) / `Sidebar` (iPad) | `BottomNav` (móvil) / `NavigationRail` (tablet) | `TopBar` o `Sidebar` (`vw >= 840`) | `Sidebar` / `TopBar` | `Sidebar` / `TopBar` |
| **Overlays y cierre** | `BottomSheet` con drag-handle / swipe-back | `BottomSheet` / gesto Back del sistema | `Dialog` centrado + `Escape` + click en scrim | `Dialog` centrado + `Escape` | `Dialog` centrado + `Escape` |
| **Scrollbars** | Indicadores nativos efímeros | Indicadores nativos efímeros | Scrollbar fina discreta | Scrollbar GTK4 overlay | Scrollbar Fluent overlay |

---

## 6. Especificación Completa de Componentes de `@elurjs/universal-ui` (Nuestro SDUI)

Todos los componentes son **DOM-free**, emiten `RichNode` estándar para `lower.ts` (o `UIResult` para apps directas), usan exclusivamente tokens §4, propiedades lógicas Taffy §3 y semántica accesible (`role`, `label`, `selected`, `disabled`).

### 6.1 Los 6 Componentes Base Elevados

| Componente | Props y variantes completas | Layout Taffy interno y acabado visual |
|---|---|---|
| **`Button`** | `variant: "primary" \| "secondary" \| "tonal" \| "outline" \| "ghost" \| "danger"`, `size: "sm" \| "md" \| "lg"`, `fullWidth: boolean`, `loading: boolean`, `disabled: boolean`, `leadingIcon`, `trailingIcon`, `label` | `row` centrado (`gap: 8`, `paddingInline: 14/16/20`, `minHeight: 36/44/50` respetando piso táctil del SO). Radio `radius.md` (`10–12px`) por defecto. Estados declarativos `pressed`/`hovered`/`focused`/`disabled`. Cuando `loading: true` (integrado con `mutations/<id>/pending`), muestra `Spinner` inline y bloquea doble tap. |
| **`Card`** | `variant: "elevated" \| "outlined" \| "subtle"`, `padding: "none" \| "sm" \| "md" \| "lg"`, `radius: "md" \| "lg"`, `interactive: boolean` | `column` (`gap: 12`, `padding: 0/12/16/20`). `elevated`: `bg.surface` + `border.subtle` (1px) + `shadow: "sm"`. `outlined`: `bg.surface` + `border.strong` (1px). `subtle`: `bg.surfaceSubtle` sin sombra. Si `interactive: true`, añade `states.pressed`/`hovered`. |
| **`Tabs`** | `variant: "segmented" \| "underline"`, `tabs: { id, label, icon?, badge? }[]`, `activeId` / signal, `fullWidth: boolean` | **`segmented`:** riel `display: "grid"`, `gridTemplateColumns: "repeat(N, minmax(0, 1fr))"`, `padding: 4`, `gap: 4`, `backgroundColor: bg.surfaceSubtle`, `borderRadius: radius.md`. Tab activo: `bg.surfaceElevated` + `shadow: "sm"` + `text.primary` (`600`). Inactivos: transparentes + `text.secondary` (`500`). **`underline`:** fila/grid con borde inferior `1px border.subtle`; tab activo con barra inferior `2.5px accent.solid` + `accent.text` (`600`). |
| **`Text`** | `variant` (§4.2), `tone: "primary" \| "secondary" \| "muted" \| "accent" \| "success" \| "warning" \| "danger" \| "onAccent"`, `maxLines`, `ellipsize: "tail" \| "middle"`, `tabularNums`, `align: "start" \| "center" \| "end"` | Hereda fuente y `fontScale` del SO, aplica `lineHeight` y `letterSpacing` exactos del rol. Dentro de filas/grids usa `minWidth: 0` para encoger sin desbordar. |
| **`TextField`** | `label`, `placeholder`, `value`, `helperText`, `errorText`, `leadingIcon`, `trailingIcon`, `size: "sm" \| "md"`, `multiline`, `disabled` | `column` (`gap: 6`): `label` (`label` tone `secondary`), caja `display: "grid"` (`auto minmax(0, 1fr) auto`) con `bg.surface`, borde `1px border.subtle` → `2px border.focus` en foco (`tone.danger.solid` si hay `errorText`), y texto auxiliar/error debajo. |
| **`Icon`** | `name: IconName`, `size: "xs" (14) \| "sm" (16) \| "md" (20) \| "lg" (24) \| number`, `tone`, `strokeWidth: 1.75` | Primitiva vectorial `vector` (`viewBox="0 0 24 24"`), nunca texto Unicode. `role="img"` con `label` accesible cuando es informativo, o `accessible: false` cuando es decorativo junto a un texto. |

### 6.2 Los 12 Componentes Ricos de Catálogo

1. **`Badge` / `Chip`**
   - Props: `label`, `tone: "neutral" | "info" | "success" | "warning" | "danger"`, `variant: "soft" | "solid" | "outline"`, `dot: boolean`, `leadingIcon`, `onPress?` (si es `Chip` interactivo/filtro).
   - Layout: `row` inline (`alignItems: "center"`, `gap: 6`, `paddingInline: 10`, `paddingBlock: 4`, `borderRadius: radius.full`), texto `caption` peso `600`.
2. **`StatCard` + `StatGrid`**
   - `StatCard`: `Card` (`elevated`) con fila superior (`label` en `bodySm`/`secondary` + `leadingIcon` en contenedor `32×32` `accent.soft`), fila principal con `alignItems: "baseline"` (`value` en `display` con `tabularNums: true` + `unit`/`delta` en `caption` con `tone.success`/`danger`).
   - `StatGrid`: `display: "grid"`, `gridTemplateColumns: "repeat(auto-fit, minmax(156px, 1fr))"`, `gap: 12`.
3. **`ListItem`**
   - Props: `overline?`, `title`, `subtitle?`, `leading?` (icono en caja suave `36×36` o `Avatar`), `trailing?` (`Badge`, texto `mono`, `Switch` o `chevron: true`), `divider: boolean`, `onPress?`.
   - Layout: `display: "grid"`, `gridTemplateColumns: "auto minmax(0, 1fr) auto"`, `alignItems: "center"`, `gap: 12`, `paddingInline: 16`, `paddingBlock: 12`, `minHeight: 56`. Garantiza 0 desbordes de texto y 0 solapes con el `trailing`.
4. **`Avatar`**
   - Props: `src?`, `initials?`, `size: "sm" (32) | "md" (40) | "lg" (56)`, `status?: "online" | "busy" | "offline"`.
   - Layout: `width: size, aspectRatio: 1, borderRadius: radius.full`, `statusDot` en `position: "absolute", bottom: 0, insetInlineEnd: 0` con borde `2px bg.surface`.
5. **`Switch`**
   - Props: `label?`, `description?`, `checked`, `disabled`, `onChange`.
   - Layout: `display: "grid"`, `gridTemplateColumns: "minmax(0, 1fr) auto"`, `alignItems: "center"`, `gap: 12`, `minHeight: 44`. Pista `44×26` (`radius.full`) con thumb animado `22×22`.
6. **`ProgressBar` & `Spinner`**
   - `ProgressBar`: pista `height: 6`, `borderRadius: radius.full`, `bg.surfaceMuted` + relleno proporcional (`width: "${pct}%"`) en `accent.solid` o `tone.*`.
   - `Spinner`: anillo vectorial rotatorio (`size: 16 | 20 | 28`), respetando `reducedMotion`.
7. **`Skeleton`**
   - Props: `variant: "text" | "rect" | "circle"`, `width`, `height`, `aspectRatio`, `lines?`.
   - Layout: cajas en `bg.surfaceMuted` con pulso de opacidad suave (`0.45 ↔ 0.9`).
8. **`AppBar`**
   - Props: `title`, `subtitle?`, `leadingAction?`, `actions?: IconButton[]`, `elevatedOnScroll?: boolean`.
   - Layout: `safeArea: "top"`, `display: "grid"`, `gridTemplateColumns: "auto minmax(0, 1fr) auto"`, `alignItems: "center"`, `minHeight: 56`, `paddingInline: 16`, borde inferior `1px border.subtle`.
9. **`NavigationShell` (`BottomNav` ↔ `NavigationRail` / `Sidebar`)**
   - Props: `items: { id, label, icon, badgeCount? }[]`, `activeId`, `header?`, `content`.
   - En móvil (`vw < 840`): `column` con `content` (`flex: 1`) + barra inferior fija `display: "grid"`, `gridTemplateColumns: "repeat(N, minmax(0, 1fr))"`, `safeArea: "bottom"`, `minHeight: 60`, `bg.surface`, borde superior `1px border.subtle`.
   - En tablet/desktop (`vw >= 840`): `display: "grid"`, `gridTemplateColumns: "240px minmax(0, 1fr)"`, con sidebar lateral izquierdo en `bg.surface` y borde `borderInlineEndWidth: 1`.
10. **`BottomSheet` & `Dialog`**
    - Un mismo componente semántico `SheetModal`: en móvil (`vw < 600`) abre como `BottomSheet` anclado abajo con `dragHandle` (`36×4`, `radius.full`), `borderTopRadius: 20` y `safeArea: "bottom"`; en tablet/desktop (`vw >= 600`) abre como `Dialog` centrado (`maxWidth: 480`, `borderRadius: 16`, `shadow: "lg"`). Siempre con `Scrim` en `position: "absolute", inset: 0`.
11. **`Toast` / `Snackbar`**
    - Props: `message`, `tone`, `actionLabel?`, `durationMs`.
    - Layout: `position: "absolute", bottom: 16, insetInline: 16` (móvil) o `bottom: 24, insetInlineEnd: 24, maxWidth: 420` (desktop), `zIndex: 50`, `shadow: "lg"`.
12. **`EmptyState`**
    - Props: `icon`, `title`, `description`, `action?`.
    - Layout: `column` centrado (`alignItems: "center"`, `gap: 12`, `padding: 32`), icono `28px` dentro de contenedor circular `56×56` en `bg.surfaceSubtle`, texto centrado `maxWidth: 320` y CTA `tonal` o `primary`.

---

## 7. Capa No-Invasiva Encima de A2UI (Estándar de Google 100% Intacto)

### 7.1 Nivel A — `A2uiDesignAdapter` sobre A2UI Basic Catalog (`v0.9` / `v1.0` puro)

El esquema JSON, los 16 tipos de componente (`A2UI_COMPONENTS`), los mensajes (`createSurface`, `updateComponents`, `updateDataModel`, `deleteSurface`) y los tests de certificación A2UI de Google **no se modifican**. Lo único que cambia es que `src/sdui/a2ui.ts` acepta un `designAdapter?: A2uiDesignAdapter` (activado por defecto con el preset `elur` cuando `@elurjs/universal-ui` está presente) que transforma cada uno de los 16 tipos estándar a `RichNode` de alta calidad:

| Componente A2UI estándar (Google) | Cómo baja HOY en `src/sdui/a2ui.ts` | Cómo baja con `A2uiDesignAdapter` (sin tocar el estándar A2UI) |
|---|---|---|
| **Root Surface** | Sin fondo unificado ni SafeArea; se pega a los bordes en móvil o se estira sin límite en 1280px | Aplica `bg.canvas`, `safeArea: "all"` en móvil, `paddingInline: 16`, y contenedor centrado `maxWidth: 960` en desktop |
| **`Tabs`** | Fila de botones de texto plano (`padding: 8`), **cero indicador visual de pestaña activa** | Riel `display: "grid"` (`repeat(N, minmax(0, 1fr))`), `bg.surfaceSubtle`, `padding: 4`, `radius.md`; pestaña seleccionada en `bg.surfaceElevated` + `shadow: "sm"` + `text.primary` `600` (o `underline` en preset `adaptive` Android) |
| **`Card`** | `padding: 16, borderRadius: 12, backgroundColor: thm.cardBg` plano sin profundidad | `bg.surface` + `border.subtle` (1px) + `shadow: "sm"` + `radius.lg` (`16`) en cards principales / `radius.md` (`12`) en anidadas + `gap: 12` |
| **`Button`** | Siempre `backgroundColor: thm.accent, borderRadius: 999` (botón azul gigante idéntico en todos lados) | Respeta `variant` estándar (`primary` vs `borderless`/secundario), radio `radius.md` (`12`), `paddingInline: 16`, altura según ergonomía del SO y `states.pressed`/`hovered`/`disabled` |
| **`Icon`** | `<Text>` con carácter Unicode (`ICON_GLYPHS[rawName] ?? "■"`, `svgPath` → `"◆"`) | Mapea todos los nombres estándar de A2UI a **vectores reales** (`type: "vector"`) del pack `@elurjs/universal-ui/icons`; si recibe `svgPath`, lo renderiza directo como path vectorial portable |
| **`Text`** | `VARIANT_STYLE` básico sin `letterSpacing`, `lineHeight` ajustado ni `ellipsize` | Aplica la escala completa §4.2 (`h1..h5`, `body`, `caption`), contraste WCAG garantizado y `minWidth: 0` en filas/grids para evitar desbordes |
| **`TextField`** | Input mínimo sin foco visual ni jerarquía de label/helper | Label `secondary`, borde `1px border.subtle` → `2px border.focus`, fondo `bg.surface`, `borderRadius: radius.sm` (`8`), `paddingInline: 12`, error en `tone.danger.text` |
| **`CheckBox`** | Fila básica sin estado visual pulido | Target `minHeight: 44`, caja `20×20` (`radius.xs`), check vectorial en `accent.solid` con borde `border.strong` cuando inactivo |
| **`Slider`** | Control genérico sin pista ni thumb estilizados | Pista `height: 4` en `bg.surfaceMuted`, tramo activo en `accent.solid`, thumb `20×20` con `shadow: "sm"` |
| **`ChoicePicker`** | Botones/radios planos sin feedback claro de selección | Chips/filas en `bg.surfaceSubtle` que transicionan a `accent.soft` + `accent.border` + `accent.text` al seleccionarse |
| **`DateTimeInput`** | Campo texto básico | Estilizado consistente con `TextField` + `leadingIcon: "calendar"` vectorial |
| **`Divider`** | Línea `1px` genérica | `1px border.subtle` con `marginBlock: 4` (horizontal) o `marginInline: 4` (vertical) |
| **`Modal`** | Contenedor flotante básico sin scrim ni jerarquía | `Scrim` (`bg.scrim`), `bg.surfaceElevated`, `shadow: "lg"`, `radius.lg`, cabecera con botón cerrar vectorial y soporte `BottomSheet` en móvil |
| **`Image`** | Sin radio ni placeholder | Respeta `fit`, añade `borderRadius: radius.md` por defecto dentro de cards y fondo `bg.surfaceSubtle` mientras carga |
| **`List` / `Row` / `Column`** | `gap` inconsistente, sin prevención de overflow | Ritmo 4pt por defecto (`gap: 12` en listas/cards, `gap: 8` en filas compactas) y `minWidth: 0` en hijos flexibles |

### 7.2 Nivel B — Catálogo Custom Firmado Oficial (`universal-ui/v1`) sobre A2UI v1.0

Aprovechando exactamente el contrato ya existente en `src/sdui/customCatalog.ts` (`SignedCatalogManifest`, `CATALOG_SIG_DOMAIN = "elur.catalog.v1\0"`, `verifyCatalogManifest`, `CatalogRegistry`):

```json
{
  "version": 1,
  "catalogId": "https://elur.dev/a2ui/catalogs/universal-ui/v1/catalog.json",
  "catalogVersion": "1.0.0",
  "components": {
    "ElurStatGrid": {
      "name": "ElurStatGrid",
      "description": "Grid responsivo Taffy (repeat auto-fit minmax) para tarjetas KPI",
      "props": {
        "minItemWidth": { "type": "number" },
        "gap": { "type": "number" }
      },
      "allowedChildren": ["ElurStatCard", "Card"],
      "fallback": { "type": "column", "style": { "gap": 12 } }
    },
    "ElurStatCard": {
      "name": "ElurStatCard",
      "props": {
        "label": { "type": "string" },
        "value": { "type": "string" },
        "unit": { "type": "string" },
        "delta": { "type": "string" },
        "deltaTone": { "type": "string", "enum": ["neutral", "success", "warning", "danger"] },
        "icon": { "type": "string" }
      },
      "required": ["label", "value"],
      "allowedParents": ["ElurStatGrid", "Column", "Row"],
      "fallback": { "type": "column", "style": { "padding": 16, "borderRadius": 12 } }
    },
    "ElurListItem": {
      "name": "ElurListItem",
      "description": "Fila estructurada en Grid (auto minmax(0,1fr) auto) con leading, cuerpo y trailing",
      "props": {
        "overline": { "type": "string" },
        "title": { "type": "string" },
        "subtitle": { "type": "string" },
        "leadingIcon": { "type": "string" },
        "badgeLabel": { "type": "string" },
        "badgeTone": { "type": "string", "enum": ["neutral", "info", "success", "warning", "danger"] },
        "chevron": { "type": "boolean" },
        "divider": { "type": "boolean" }
      },
      "required": ["title"],
      "fallback": { "type": "row", "style": { "gap": 12, "padding": 12 } }
    },
    "ElurBadge": {
      "name": "ElurBadge",
      "props": {
        "label": { "type": "string" },
        "tone": { "type": "string", "enum": ["neutral", "info", "success", "warning", "danger"] },
        "variant": { "type": "string", "enum": ["soft", "solid", "outline"] },
        "dot": { "type": "boolean" }
      },
      "required": ["label"],
      "fallback": { "type": "text" }
    },
    "ElurButton": {
      "name": "ElurButton",
      "props": {
        "label": { "type": "string" },
        "variant": { "type": "string", "enum": ["primary", "secondary", "tonal", "outline", "ghost", "danger"] },
        "size": { "type": "string", "enum": ["sm", "md", "lg"] },
        "leadingIcon": { "type": "string" },
        "fullWidth": { "type": "boolean" }
      },
      "required": ["label"],
      "fallback": { "type": "button" }
    }
  },
  "sig": { "alg": "Ed25519", "kid": "elur-catalog-prod-1", "value": "<firma base64url>" }
}
```

### 7.3 Impacto Práctico en una App MCP Real (Caso `FieldPulse Ops`)

- **Con Nivel A (sin cambiar una línea del agente MCP actual):** los tabs `Tablero | Crear | Permisos | IA` pasan a un control segmentado equitativo en Grid con pill activa; las 4 tarjetas KPI ganan contraste armónico `bg.canvas`/`bg.surface` con bordes y sombras suaves; los textos largos dejan de cortar contra los bordes.
- **Con Nivel B (`universal-ui/v1` vía MCP):**
  - El bloque de 4 KPIs pasa a `ElurStatGrid` (`repeat(auto-fit, minmax(156px, 1fr))`) con iconos vectoriales y alineación `baseline` para `$4,480 USD`.
  - El texto concatenado `\n• FP-101...` desaparece y pasa a 5 `ElurListItem` reales con badge semántico (`CRÍTICA` rojo suave, `ALTA` ámbar suave, `EN CURSO` azul suave) y chevron.
  - En `Permisos`, en vez de 4 botones azules idénticos apilados, cada sensor es un `ElurListItem` con icono vectorial (`camera`, `mic`, `paperclip`, `map-pin`), `ElurBadge` de estado (`granted` en verde suave), metadato en `mono` y botón `ElurButton variant="tonal" size="sm"` — manteniendo **1 acción `primary`** real por vista.

---

## 8. Primitivas Faltantes en el IR (`src/ir/schema.ts`) y los 5 Renderers Nativos

Todas las extensiones son **aditivas** en el IR y tienen degradación segura en hosts que aún no implementen un opcode nuevo:

### 8.1 Primitiva Vectorial (`type: "vector"`) + Pack Base Embebido
- **IR:** `{ type: "vector", props: { viewBox?: string, paths: string[], stroke?: string, fill?: string, strokeWidth?: number, lineCap?: "round" | "butt", lineJoin?: "round" | "miter" } }`.
- **Implementación por host:**
  - **Android:** `androidx.core.graphics.PathParser.createPathFromPathData` + `Canvas.drawPath` en vista ligera `ElurVectorView` (caché de `Path` por hash).
  - **iOS:** parser compacto SVG-path → `CGMutablePath` en `CAShapeLayer` (nítido a `@2x`/`@3x`).
  - **Web:** `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor">` nativo.
  - **Linux (GTK4):** `GskPathBuilder` / Cairo `cairo_path` en `GtkDrawingArea` con escala HiDPI.
  - **Windows:** Direct2D `ID2D1PathGeometry` / Win2D.
- **Pack base embebido (~120 iconos geométricos estilo Lucide, trazo `1.75px`, ~12 KB gzip):**
  - **Navegación:** `home`, `menu`, `arrow-left`, `arrow-right`, `chevron-right`, `chevron-down`, `x`, `external-link`, `more-horizontal`, `more-vertical`.
  - **Acciones:** `plus`, `minus`, `check`, `edit`, `trash`, `copy`, `share`, `download`, `upload`, `refresh`, `send`, `search`, `filter`, `sliders`.
  - **Estado y feedback:** `info`, `alert-circle`, `alert-triangle`, `check-circle`, `x-circle`, `shield`, `shield-check`, `lock`, `unlock`, `sparkles`, `bell`, `clock`.
  - **Hardware / Campo:** `camera`, `image`, `mic`, `mic-off`, `volume-2`, `map-pin`, `navigation`, `compass`, `paperclip`, `file`, `file-text`, `folder`, `wifi`, `wifi-off`, `battery`, `qr-code`.
  - **Dominio / UI:** `user`, `users`, `calendar`, `credit-card`, `dollar-sign`, `trending-up`, `trending-down`, `activity`, `layers`, `grid`, `list`, `settings`, `sun`, `moon`, `eye`, `eye-off`.

### 8.2 Estados Interactivos Declarativos (`style.states`)
- **IR:** `style.states?: { pressed?: StyleSubset, hovered?: StyleSubset, focused?: StyleSubset, disabled?: StyleSubset }`.
- **Ejecución nativa (0 roundtrips a JS por toque/hover):**
  - **Android:** reutiliza y amplía `StateListAnimator` (`ElurRenderer.kt:4437`) + `RippleDrawable` en `pressed`.
  - **iOS:** `UIControl` / `UIGestureRecognizer` con `UIView.animate(0.12)` + `UIImpactFeedbackGenerator` opcional.
  - **Web:** CSS rules generadas (`:hover`, `:active`, `:focus-visible`, `:disabled`).
  - **Linux (GTK4):** estados CSS GTK (`:hover`, `:active`, `:focus-visible`, `:disabled`).
  - **Windows:** `VisualStateManager` (`PointerOver`, `Pressed`, `Focused`, `Disabled`).

### 8.3 Sombras Estructuradas (`style.shadow`)
- **IR:** `style.shadow?: "none" | "sm" | "md" | "lg" | { x: number, y: number, blur: number, spread?: number, color: string }`.
- **Implementación:** `CALayer` shadow + `shadowPath` (iOS), `elevation` + `outlineAmbientShadowColor`/`outlineSpotShadowColor` en API 28+ (Android), `box-shadow` (Web/Linux/Windows). En modo `dark`, el Design System refuerza automáticamente la separación con `border.subtle` (`1px`) para que las cards no se fundan con el fondo.

### 8.4 Texto de Producción (`maxLines`, `ellipsize`, `tabularNums`, Fuentes Custom)
- Unificar `props.maxLines` y `props.ellipsize: "tail" | "middle" | "clip"` en los 5 hosts (evitando que Android, iOS, Web y Linux trunquen distinto).
- Añadir `style.tabularNums: boolean` → `fontFeatureSettings = "tnum"` (Android), `UIFontDescriptor.FeatureKey.numberSpacing` (iOS), `font-variant-numeric: tabular-nums` (Web/GTK/DirectWrite).
- Registro uniforme de fuentes embebidas: `ElurFontRegistry` (Android), `CTFontManagerRegisterGraphicsFont` (iOS), `@font-face` (Web), Fontconfig/Pango (Linux), DirectWrite (Windows).

### 8.5 `safeArea` Declarativo y Transiciones Suaves
- `style.safeArea?: "none" | "top" | "bottom" | "horizontal" | "all"` — suma automáticamente los `windowInsets` del SO al `padding` lógico en Taffy.
- `style.transition?: { properties: ("opacity" | "transform" | "backgroundColor")[], durationMs: number }` — usado para cambios de tab, apertura de `BottomSheet`/`Dialog`, aparición de `Toast` y `Switch`, desactivado automáticamente cuando `reducedMotion` está activo.

---

## 9. Superpoderes del Oráculo Taffy 0.14 (Sin Romper Nada)

Esta es la pieza diferenciadora de Elur Universal frente a cualquier otro framework: **validar matemáticamente layout, ergonomía, SafeArea, Dynamic Type, RTL, contraste WCAG y calidad de diseño en `< 3 ms` antes de que la UI llegue al dispositivo del usuario.**

### 9.1 Garantías Estrictas de Retrocompatibilidad
1. **Protocolo `node ...` / `layout ...` 100% retrocompatible:** `native/layout-taffy/src/oracle.rs` sigue aceptando exactamente los programas existentes y devolviendo `id x y w h` cuando se invoca `layout root W H [rtl]`.
2. **Reglas existentes intactas:** `sdui.layout.overflow`, `zero-size`, `text-truncated`, `text-cramped`, `overlap`, `sdui.oracle.flexstrict`, `unsupported_grid_feature`, `unmeasured`, `binding`, `sdui.a11y.touch-target`, `label`, `legibility` y `contrast` conservan sus IDs, semántica y tests en verde.
3. **100% determinista y sandbox puro:** `layout_oracle.wasm` sigue sin acceso a filesystem, red ni reloj.

### 9.2 Extensiones Aditivas en `native/layout-taffy/src/oracle.rs` y `src/sdui/oracle.ts`

#### 1. Exponer `contentSize` (`cw ch`) desde `elur_layout_get_content_size`
`elur_layout.h:96` ya expone `elur_layout_get_content_size(tree, node, &cw, &ch)`. En `oracle.rs`, si el comando es `layout root W H [ltr|rtl] +content` (opt-in retrocompatible):
- Emite `id x y w h cw ch` (7 columnas).
- `parseOracleRects` (`src/sdui/oracle.ts:366`) sigue leyendo `p[0..4]` sin romperse, y un nuevo `parseOracleMetrics` lee opcionalmente `cw = +p[5], ch = +p[6]`.
- **Poder desbloqueado:** detectar **clipping silencioso dentro de contenedores no-scroll** (`cw > w + 0.5` o `ch > h + 0.5`), incluso cuando el contenedor padre cabe perfectamente dentro del viewport.

#### 2. Estimador determinista de texto calibrado por categoría de glifo
Hoy `src/sdui/oracle.ts:82` usa `GLYPH_ADVANCE = 0.52` constante (±20% de margen). Reemplazarlo por una tabla determinista pura (sin fuentes externas):

| Categoría de carácter | Factor de avance relativo a `fontSize` |
|---|---|
| Estrechos (`i`, `l`, `I`, `t`, `f`, `j`, `1`, `.`, `,`, `:`, `;`, `\|`, `'`) | `0.30` |
| Espacios (` `) | `0.28` |
| Minúsculas estándar latinas + dígitos generales | `0.53` |
| Dígitos tabulares (`tabularNums: true`) | `0.58` uniforme |
| Mayúsculas estándar (`A-Z` salvo `I/M/W`) | `0.66` |
| Anchos (`M`, `W`, `m`, `w`, `@`, `%`, `#`, `&`) | `0.82` |
| CJK / Emojis (codepoints wide) | `1.00` |
| **Multiplicador bold (`fontWeight >= 600`)** | `× 1.06` |

- Reduce el margen de error de `±20%` a `~±7%`, haciendo mucho más confiables `sdui.layout.text-truncated`, `sdui.layout.text-cramped` y `sdui.layout.clipped-by-parent`.

### 9.3 Las 4 Pasadas Multi-Escenario en `< 3 ms` (WASM In-Process)

Como `layout_oracle.wasm` evalúa un árbol de ~80 nodos en `~0.3–0.6 ms` (`src/sdui/wasmOracle.ts`), `sdui_inspect` / `a2ui_inspect` puede correr 4 pasadas deterministas por defecto (o configurables por perfil):

| Pasada | Configuración Taffy ejecutada | Qué certifica |
|---|---|---|
| **1. Multi-Viewport** *(existente)* | `phone-390x844`, `tablet-768x1024`, `desktop-1280x800` | Overflow global, balance de grids, targets táctiles, overlap |
| **2. SafeArea / Insets de SO** *(nueva)* | Perfil iOS (`top: 59, bottom: 34`) y Android (`top: 28, bottom: 24`) sobre `phone-390x844` | Ningún botón, tab, título o texto cae bajo el Dynamic Island, notch o barra de gestos |
| **3. Dynamic Type (`fontScale: 1.35`)** *(nueva)* | Re-evaluación de `phone-390x844` escalando `fontSize` y `lineHeight` `× 1.35` | Ningún botón, card o tab con altura fija corta texto cuando el usuario sube el tamaño de letra en iOS/Android |
| **4. Paridad RTL (`layout root W H rtl`)** *(nueva)* | Aprovecha el parámetro `rtl` **ya implementado en `oracle.rs:145`** | Ningún componente desborda ni solapa al invertir la dirección de lectura (árabe/hebreo) |

### 9.4 Catálogo Completo de Nuevas Reglas de Diagnóstico

#### A. Reglas de Geometría y Layout (`sdui.layout.*`)

| Regla | Severidad | Condición exacta sobre rects / Taffy | `hint` para el agente MCP / autor |
|---|---|---|---|
| `sdui.layout.clipped-by-parent` | `warn` (`error` si es `interactive` o `text`) | Ancestro directo o cercano sin `scroll` (`overflow: hidden` o caja acotada) donde el rect absoluto del hijo satisface `child.x + child.w > parent.x + parent.w + 1` o `parent.cw > parent.w + 1` | "Use `minWidth: 0`, `flexShrink: 1`, `maxLines` con `ellipsize` o un `display: 'grid'` (`minmax(0, 1fr)`)" |
| `sdui.layout.overlap` *(mejorada)* | `warn` | Excluye falsos positivos cuando uno de los hermanos tiene `position: "absolute"` y es un badge/scrim intencional; mantiene el `warn` estricto para todo solape entre hermanos en flujo (`static`/`relative`) | "Ajuste `gap`, `flexWrap` o use `display: 'grid'`" |
| `sdui.layout.occluded-interactive` | `warn` | Un nodo `position: "absolute"` (con mayor `zIndex` u orden posterior) cubre `> 25%` del área de un nodo `interactive` o `text` que no es su ancestro/ancla ni está bajo un `Modal`/`Scrim` activo | "Reubique el overlay o añada margen inferior para que no tape controles interactivos" |
| `sdui.layout.safe-area-intrusion` | `warn` | En pasada SafeArea móvil, un nodo visible `interactive` o `text` intersecta `y < inset.top` o `y + h > viewport.h - inset.bottom` sin ancestro con `safeArea` adecuado | "Añada `safeArea: 'top'/'bottom'` o padding equivalente a `windowInsets`" |
| `sdui.layout.rtl-overflow` | `warn` | En pasada `rtl`, aparece un `overflow` o `overlap` que no existía en `ltr` | "Sustituya `paddingLeft/Right` o `marginLeft/Right` físicos por `paddingInline`/`marginInlineStart`" |
| `sdui.layout.grid-track-overflow` | `warn` | Contenedor `display: "grid"` cuya suma de pistas fijas en `px` + `(cols - 1) * gap` excede el ancho disponible del contenedor/viewport | "Reemplace pistas fijas en `px` por `fr` o `repeat(auto-fit, minmax(156px, 1fr))`" |

#### B. Reglas de Accesibilidad y Ergonomía (`sdui.a11y.*`)

| Regla | Severidad | Condición exacta | `hint` |
|---|---|---|---|
| `sdui.a11y.font-scale-break` | `warn` | En pasada `fontScale: 1.35`, un nodo que era legible en `1.0x` pasa a `text-cramped`, `clipped-by-parent` u `overflow` | "Evite `height` fijo en botones/cards con texto; use `minHeight` y `paddingBlock`" |
| `sdui.a11y.touch-spacing` | `warn` | En `phone-390x844`, dos nodos visibles `interactive` adyacentes (sin solape) tienen brecha `< 8pt` en el eje que los separa | "Aumente `gap` del contenedor a `>= 8` para evitar toques accidentales" |
| `sdui.a11y.interactive-contrast` | `warn` | Borde de `text-input` o fondo/borde del estado activo de `tab`/`switch` tiene `contrastRatio < 3.0` contra su fondo efectivo (WCAG 2.1 Non-text Contrast 1.4.11) | "Use `border.strong` / `border.focus` o `accent.solid` con contraste `>= 3:1`" |

#### C. Reglas de Calidad Visual y Design System (`sdui.design.*`)

Diseñadas para cerrar el ciclo autónomo **`inspect -> fix -> publish`** de los agentes MCP (severidad `info` por defecto, elevable a `warn` en modo `strictDesign: true`):

| Regla | Condición exacta | `hint` para el agente MCP |
|---|---|---|
| `sdui.design.tab-active-distinction` | Dentro de un `role="tablist"`, el tab con `selected: true` tiene idéntico `backgroundColor`, `color`, `borderBottomWidth` y `fontWeight` que los tabs inactivos *(habría detectado automáticamente el defecto visual de `Tabs` en `a2ui.ts`)* | "Aplique indicador visual claro al tab activo (pill en `bg.surfaceElevated` o barra inferior `accent.solid`)" |
| `sdui.design.primary-competition` | Existen `> 2` botones con fondo sólido de acento (`primary`) visibles simultáneamente en el mismo viewport/contenedor | "Conserve 1 CTA `primary` principal y use `tonal`, `outline` o `ghost` para acciones secundarias" |
| `sdui.design.spacing-rhythm` | Valores de `padding`, `margin` o `gap` positivos distintos de `1`/`2` que no son múltiplos de `4` (`v % 4 !== 0`) | "Alinee espaciados al ritmo 4pt (`4, 8, 12, 16, 20, 24`)" |
| `sdui.design.flat-bullet-wall` | Un nodo `text` contiene `>= 4` líneas iniciadas por `• `, `- ` o `* ` | "Sustituya texto concatenado con viñetas por `List` + `ElurListItem` estructurado" |
| `sdui.design.desktop-line-length` | En `desktop-1280x800`, un nodo `text` de tipo `body` con `> 80` caracteres tiene `rect.w > 760` | "Acote el contenedor de lectura con `maxWidth: 720–960` o distribuya en columnas con `display: 'grid'`" |

### 9.5 Contrato Retrocompatible de Respuesta de `sdui_inspect` / `a2ui_inspect`

Los campos actuales (`ok`, `surfaceId`, `engine`, `viewports`, `diagnostics`) se mantienen intactos. Se añaden de forma aditiva `checks` y `designScore`:

```json
{
  "ok": true,
  "surfaceId": "home",
  "engine": "taffy",
  "viewports": {
    "phone-390x844": { "ok": true, "errors": 0, "warnings": 0, "nodeCount": 61, "oracleEvaluated": true, "diagnostics": [] },
    "tablet-768x1024": { "ok": true, "errors": 0, "warnings": 0, "nodeCount": 61, "oracleEvaluated": true, "diagnostics": [] },
    "desktop-1280x800": { "ok": true, "errors": 0, "warnings": 0, "nodeCount": 61, "oracleEvaluated": true, "diagnostics": [] }
  },
  "checks": {
    "safeArea": { "ok": true, "warnings": 0 },
    "fontScale135": { "ok": true, "warnings": 0 },
    "rtlParity": { "ok": true, "warnings": 0 },
    "a11y": { "ok": true, "warnings": 0 },
    "design": { "score": 96, "infos": 1, "warnings": 0 }
  },
  "diagnostics": []
}
```

- **Fórmula transparente de `design.score` (`0..100`):** arranca en `100`, resta `-15` por cada `error` de layout/a11y, `-6` por cada `warn` (`clipped-by-parent`, `touch-spacing`, `safe-area-intrusion`, `font-scale-break`, `tab-active-distinction`, `contrast`) y `-2` por cada `info` de `sdui.design.*` (piso `0`). Nunca bloquea `ok: true` salvo en errores reales o cuando el servidor activa `minDesignScore`.

---

## 10. Plan de Implementación por Fases y Criterios de Aceptación

### Fase 1 — Fundaciones de `@elurjs/universal-ui` + Capa A2UI No-Invasiva
- **Alcance:**
  - Crear `packages/universal-ui` con tokens semánticos `light`/`dark` (§4.1–4.3), `deriveAccentTokens`, presets `elur` y `adaptive`, y mapa de ergonomía `__ELUR_PLATFORM__` (§5).
  - Implementar `A2uiDesignAdapter` y conectarlo de forma opcional/no-invasiva en `src/sdui/a2ui.ts` (Nivel A §7.1): `Tabs` en Taffy Grid con indicador activo real, `Card` con superficie/borde/sombra, `Button` con variantes/radios/estados, escala tipográfica y `Root Surface`.
- **Criterios de aceptación:**
  - `tokens-contrast.test.ts` verifica `contrastRatio >= 4.5:1` en todos los pares texto/fondo de `light` y `dark`.
  - Toda la suite actual de certificación A2UI (`SDUI / A2UI Standard Certification`) sigue 100% en verde sin modificar un solo test del estándar de Google.
  - Re-renderizar `FieldPulse Ops` sin tocar su script MCP muestra mejora visual inmediata en tabs activos, tarjetas, contraste y tipografía.

### Fase 2 — Superpoderes del Oráculo Taffy 0.14
- **Alcance:**
  - Extender `native/layout-taffy/src/oracle.rs` con salida aditiva `+content` (`cw ch`) usando `tree.get_content_size` y recompilar `layout_oracle.wasm`.
  - Actualizar `src/sdui/oracle.ts` con estimador calibrado por categoría de glifo, registro de `position`/`zIndex`/`tabSelected` en `OracleNode`, las 3 nuevas pasadas (`safeArea`, `fontScale: 1.35`, `rtl`), y todas las reglas de §9.4.
  - Exponer `checks` y `design.score` en `sdui_inspect` / `a2ui_inspect` (`packages/sdui-server`).
- **Criterios de aceptación:**
  - 100% de los tests actuales del Oráculo y `layout-taffy` (`cargo test`) pasan sin modificación.
  - Tiempo total de las 4 pasadas en `layout_oracle.wasm` para un árbol de 80 nodos `< 3 ms`.
  - Tests dedicados verifican detección real de `clipped-by-parent`, `safe-area-intrusion`, `font-scale-break`, `rtl-overflow`, `touch-spacing`, `tab-active-distinction`, y ausencia de falsos positivos de `overlap` con `position: "absolute"`.

### Fase 3 — Primitivas Faltantes en IR y los 5 Renderers Nativos
- **Alcance:**
  - Añadir al IR (`src/ir/schema.ts`): `type: "vector"`, `style.states`, `style.shadow`, `maxLines`/`ellipsize`/`tabularNums`, `safeArea` y `transition`.
  - Implementar soporte en los 5 targets (`web`, `android`, `linux`, `ios`, `windows`) con fallback limpio en hosts anteriores.
  - Integrar el pack base de ~120 iconos vectoriales en `@elurjs/universal-ui/icons` y conectar `A2uiDesignAdapter` para mapear `Icon` estándar de A2UI a vectores reales.
- **Criterios de aceptación:**
  - Iconos vectoriales nítidos a `@1x/@2x/@3x` en Android, iOS, Web, Linux y Windows (cero `"■"`/`"◆"` para iconos estándar).
  - Feedback táctil/hover/focus fluido sin viajes al hilo JS.
  - Paridad visual de truncado (`maxLines`/`ellipsize`) y `tabularNums` entre Web y nativo.

### Fase 4 — Catálogo Rico `@elurjs/universal-ui` + `universal-ui/v1` + Templates + CI Visual
- **Alcance:**
  - Implementar los 18 componentes (§6) sobre Taffy Grid, propiedades lógicas + RTL, `display: "contents"`, `aspectRatio` y `baseline`.
  - Publicar el `SignedCatalogManifest` Ed25519 `https://elur.dev/a2ui/catalogs/universal-ui/v1/catalog.json` con fallbacks declarativos y soporte en `sdui_catalog`/`sdui_schema` del gateway MCP.
  - Actualizar los templates de `elur create` y añadir validación visual automatizada (capturas `light`/`dark` en `phone`/`tablet`/`desktop` + verificación `designScore >= 90`) en GitHub Actions.
- **Criterios de aceptación:**
  - Todos los componentes del catálogo pasan las 4 pasadas del Oráculo Taffy (`0 errors`, `0 warnings`, `RTL OK`, `fontScale 1.35 OK`).
  - Demo E2E vía MCP (ej. `FieldPulse Ops v2`) compuesta 100% por agente usando `universal-ui/v1` logra acabado visual equivalente a una app comercial en Flutter / Jetpack Compose / SwiftUI en los 5 targets.

---

## 11. Motor de Diseño Responsive **Elur Forma**, Catálogo Completo SDUI/A2UI (`v0.6.0`) y Paridad de Renderers

### 11.1 Identidad del Motor: **Elur Forma**

El motor de diseño universal de Elur se denomina **Elur Forma** (`export const DESIGN_ENGINE_NAME = "Elur Forma"` en `@elurjs/universal-ui`). Su filosofía combina tres pilares en una única abstracción DOM-free:

1. **Responsive intrínseco de primera clase (sin media queries CSS):**
   - **Breakpoints canónicos (`RESPONSIVE_BREAKPOINTS`):** `compact: 600`, `medium: 840`, `expanded: 1040`.
   - **Centrado automático en Desktop / Web (`maxWidth: 1040`):** tanto `ElurPage` como el adaptador raíz de `createUniversalUiDesignAdapter` envuelven automáticamente la superficie en un lienzo de ancho completo (`width: "100%", flex: 1, backgroundColor: canvas, alignItems: "center"`) con contenedor interno acotado a `maxWidth: 1040` (`alignSelf: "center"`). Esto elimina líneas ilegibles de 1920px en Web y mantiene el 100% de fluidez en Android (`390–412px`) y ventanas compactas de Linux (`460px`).
   - **Espaciado inferior seguro para scroll táctil:** en plataformas táctiles (`ios`, `android`), `ElurPage` y la raíz adaptada garantizan `paddingBottom >= 72` (`>= 40` en desktop) sin ser sobrescrito por `padding` general, evitando que la barra de gestos o el último elemento queden cortados al hacer scroll.
   - **Primitivas responsive sobre Taffy 0.14 CSS Grid:**
     - **`ElurPage` (`buildPage`):** contenedor raíz responsive centrado (`maxWidth`, `paddingInline`, `paddingBottom`, `gap`).
     - **`ElurGrid` (`buildGrid`):** grilla Taffy CSS Grid general (`repeat(auto-fit, minmax(minItemWidth, 1fr))` o columnas fijas `columns`).
     - **`ElurSplit` (`buildSplit`):** diseño maestro/detalle o 2 paneles responsive:
       - *Modo intrínseco (por defecto, sin `viewportSignal`):* usa `repeat(auto-fit, minmax(326px, 1fr))` con `alignItems: "start"`. En móvil (`360–600px`) y Linux compacto (`460px`) apila en **1 columna con 0px de desborde** (`326 <= 328px` incluso en 360px); en tablet (`768px`) y Desktop/Web (`1040px`) se divide automáticamente en **2 columnas paralelas equilibradas** (`496px | 496px`) sin requerir ninguna señal JS de viewport.
       - *Modo asimétrico (con `viewportSignal`, ej. `"vw"`):* alterna en `breakpoint` entre pila 1-col y tracks asimétricos (`"50/50"`, `"60/40"`, `"65/35"`, `"sidebar"` `260px minmax(0, 1fr)`).
     - **`ElurStatGrid` (`buildStatGrid`):** grilla de KPIs (`repeat(auto-fit, minmax(156px, 1fr))`) — automáticamente 2×2 en móvil/Linux compacto y 4×1 en Desktop/Web.
     - **`ElurFormGrid` (`buildFormGrid`):** grilla responsive de formularios (`repeat(auto-fit, minmax(240px, 1fr))`).
     - **`ElurNavigationShell` (`buildNavigationShell`):** alterna automáticamente entre **BottomNav** en móvil (`< 840px`) y **Sidebar fija de 240px en Taffy Grid** en tablet/desktop (`>= 840px`).

### 11.2 Catálogo Completo `universal-ui/v1` (22 Componentes SDUI + A2UI)

Todos los componentes siguientes están registrados en `UNIVERSAL_UI_COMPONENT_SCHEMAS`, firmables con Ed25519 vía `signUniversalUiCatalogManifest`, expuestos con fallbacks declarativos para clientes antiguos y compilados automáticamente en los 5 formatos de `sdui_schema` (`json-schema`, `openai`, `anthropic`, `gemini`, `gbnf`):

| Componente | Categoría | Motor Taffy / Layout | Props principales | Fallback declarativo |
|---|---|---|---|---|
| `ElurPage` | Responsive | `width: 100%`, `maxWidth: 1040`, `alignSelf: center`, safe bottom scroll | `maxWidth`, `paddingInline`, `paddingBottom`, `gap` | `column` |
| `ElurGrid` | Responsive | `display: grid`, `repeat(auto-fit, minmax(..., 1fr))` o `repeat(N, ...)` | `minItemWidth`, `columns`, `gap` | `column` |
| `ElurSplit` | Responsive | Intrínseco `minmax(326px, 1fr)` (1-col móvil ↔ 2-col desktop) o `viewportSignal` | `ratio` (`50/50`\|`60/40`\|`65/35`\|`sidebar`), `breakpoint`, `viewportSignal`, `gap` | `column` |
| `ElurNavigationShell` | Responsive / Nav | `when vw >= 840`: Sidebar `240px minmax(0, 1fr)` / BottomNav | `items`, `activeSignal`, `viewportSignal` | `column` |
| `ElurStatGrid` | Responsive / Datos | `display: grid`, `repeat(auto-fit, minmax(156px, 1fr))` | `minItemWidth`, `gap` | `column` |
| `ElurFormGrid` | Responsive / Form | `display: grid`, `repeat(auto-fit, minmax(240px, 1fr))` | `minFieldWidth`, `gap` | `column` |
| `ElurAppBar` | Navegación | `display: grid`, `auto minmax(0, 1fr) auto`, `minHeight: 56` | `title`, `subtitle`, `leadingIcon` | `row` |
| `ElurCard` | Superficie | `column` con elevación/borde calibrado y `stateStyle` | `variant` (`elevated`\|`outlined`\|`subtle`), `padding` (`none`\|`sm`\|`md`\|`lg`), `interactive` | `column` |
| `ElurStatCard` | Datos | `alignItems: baseline` para valor + unidad, `tabularNums` | `label`, `value`, `unit`, `delta`, `deltaTone`, `icon` | `column` |
| `ElurListItem` | Datos | `display: grid`, `auto minmax(0, 1fr) auto`, `minHeight: 56` | `overline`, `title`, `subtitle`, `leadingIcon`, `badgeLabel`, `badgeTone`, `chevron`, `divider` | `row` |
| `ElurButton` | Acción | `minHeight >= 44`, `stateStyle` nativo (`hovered`/`pressed`/`focused`) | `label`, `variant` (`primary`\|`secondary`\|`tonal`\|`outline`\|`ghost`\|`danger`), `size` (`sm`\|`md`\|`lg`), `leadingIcon`, `trailingIcon`, `fullWidth` | `button` |
| `ElurBadge` | Estado | Pill semántico WCAG AA con punto opcional | `label`, `tone` (`neutral`\|`info`\|`success`\|`warning`\|`danger`), `variant` (`soft`\|`solid`\|`outline`), `dot`, `leadingIcon` | `text` |
| `ElurChip` | Estado / Filtro | Chip compacto semántico interactivo o informativo | `label`, `tone`, `variant`, `dot`, `leadingIcon` | `text` |
| `ElurAvatar` | Identidad | `aspectRatio: 1` circular + indicador de estado | `src`, `initials`, `size` (`sm`\|`md`\|`lg`), `status` (`online`\|`busy`\|`offline`) | `column` |
| `ElurSwitch` | Formulario | Fila en Taffy Grid `minmax(0, 1fr) auto` | `label`, `description`, `checked`, `disabled` | `switch` |
| `ElurProgress` | Feedback | Barra lineal con track semántico | `value`, `max`, `tone`, `label` | `column` |
| `ElurSpinner` | Feedback | Arco vectorial en `<canvas>` | `size`, `label` | `text` |
| `ElurSkeleton` | Feedback | Placeholder con `aspectRatio` (0 CLS) | `variant` (`text`\|`rect`\|`circle`), `height`, `aspectRatio`, `lines` | `column` |
| `ElurToast` | Feedback | Banner flotante con acento lateral semántico | `message`, `tone`, `actionLabel` | `row` |
| `ElurEmptyState` | Feedback | Estado vacío centrado con icono vectorial y CTA | `icon`, `title`, `description`, `actionLabel` | `column` |
| `ElurSheetModal` | Overlay | Diálogo/sheet accesible enlazado a señal booleana | `title`, `openSignal` | `column` |
| `ElurIcon` | Vector | Primitiva `<canvas>` 24×24 sobre 80+ iconos geométricos | `name`, `size` (`xs`\|`sm`\|`md`\|`lg`), `tone` | `text` |

> **Compatibilidad A2UI intacta:** además de estos 22 componentes en `universal-ui/v1`, los **16 componentes estándar de Google A2UI** (`Text`, `Button`, `Card`, `Tabs`, `List`, `Row`, `Column`, `Icon`, `TextField`, `CheckBox`, `Slider`, `Divider`, `Image`, `Modal`, `DateTimeInput`, `ChoicePicker`) permanecen 100% conformes al estándar y reciben automáticamente el acabado de **Elur Forma** vía `createUniversalUiDesignAdapter`.

### 11.3 Descubrimiento Automático en MCP (`sdui_catalog` y `sdui_schema`)

Al configurar el gateway `@elurjs/sdui-server` con `catalogRegistry` (via `registerUniversalUiCatalog`) y `designAdapter` (via `createUniversalUiDesignAdapter`):

1. **`sdui_catalog`** retorna:
   - `designEngine`: `{ name: "Elur Forma", package: "@elurjs/universal-ui", breakpoints: { compact: 600, medium: 840, expanded: 1040 }, responsiveComponents: ["ElurPage", "ElurGrid", "ElurSplit", "ElurStatGrid", "ElurNavigationShell", "ElurFormGrid"] }`.
   - `a2uiComponents`: los 16 componentes estándar de Google A2UI sin modificar.
   - `customCatalogs`: lista de IDs registrados (incluye `https://elur.dev/a2ui/catalogs/universal-ui/v1/catalog.json`).
   - `customCatalogManifests`: esquemas completos (descripción, props, enums, `required`, `allowedChildren`, `fallback`) de cada catálogo registrado.
2. **`sdui_schema`** (`json-schema` | `openai` | `anthropic` | `gemini` | `gbnf`):
   - Compila automáticamente los componentes de `config.catalogRegistry.listManifests()` junto con todas sus propiedades y enums (incluyendo props responsive como `maxWidth`, `minItemWidth`, `columns`, `ratio`, `breakpoint`, `viewportSignal`) dentro del esquema estricto del LLM.
   - En `a2ui.ts`, las propiedades string de componentes custom soportan reactivamente interpolación `${/path}`, `{ "@path": "/..." }` y `{ "@call": "..." }` igual que el catálogo base.

### 11.4 Paridad de Renderers Multiplataforma (`v0.6.0`)

Para garantizar fidelidad idéntica de Elur Forma en los 5 targets:
- **Contrato tipográfico `lineHeight` (ADR-0140):** toda la escala tipográfica emite multiplicadores CSS sin unidad (`1.2..1.45`), interpretados de forma idéntica por Web, Android (`ElurRenderer.kt`) y Linux (`elur_applicator.cpp`).
- **Iconos vectoriales `<canvas>` 24×24 con paridad total:**
  - **Android:** `ElurCanvasView` reproduce `props.draw` (`save`, `scale`, `path`, `circle`, `line`, `arc`, `restore`) con anti-aliasing nativo y soporte completo `rgb()`/`rgba()` en `parseElurColor`.
  - **Linux (GTK4):** `elur_applicator.cpp` implementa `GtkDrawingArea` + **Cairo** (`onCanvasDraw` + parser completo de SVG paths `M/L/H/V/C/S/Q/A/Z` con conversión de arcos elípticos a cúbicas de Bézier y trazos `CAIRO_LINE_CAP_ROUND` / `CAIRO_LINE_JOIN_ROUND`).
  - **Web:** `replayCanvas` en `src/backends/web/index.ts` sincroniza el backing store del `<canvas>` al tamaño real (`style.width/height × devicePixelRatio`) con `ctx.setTransform(dpr, 0, 0, dpr, 0, 0)` y re-ejecuta el dibujo cuando llegan dimensiones de estilo después de `draw`.
- **Scroll completo en Android (`ElurScrollView.kt`):** `syncContentExtent()` actualiza `contentView.layoutParams.height` y dispara `requestLayout()` al crecer el contenido calculado por Taffy, garantizando que todo el árbol —incluyendo footers y márgenes inferiores— haga scroll sin cortes.
- **Medida de texto subpíxel con `ceil` en todos los hosts nativos (Android, Linux, Windows, iOS/macOS):** Taffy consulta el ancho libre (`wMode=UNDEFINED`) y luego re-mide con ese ancho exacto (`wMode=EXACTLY`). Si el host trunca o redondea hacia abajo un ancho fraccionario (p.ej. `35.4px → 35px`), la segunda pasada envuelve innecesariamente la última palabra a 2 líneas. Todos los hosts nativos aplican `ceil` tanto al medir como al aplicar `availW` (`pango_layout_get_size` + `ceil` en Linux, `ceil(w)` + `max(getLineMax, getLineWidth)` en Android, `std::ceil` en Windows — y mismo contrato obligatorio para CoreText en iOS/macOS).
- **Acciones nativas (`action.module`, `requiresPermission`, `permission`, `event`, `mutation`) en catálogo base y componentes custom `Elur*`:**
  - En `src/sdui/a2ui.ts`, la rama de catálogos custom (`default:`) ahora baja `c.action` vía `actionToDo` hacia `events.press`, permitiendo que `ElurButton`, `ElurListItem`, `ElurChip` y `ElurCard` disparen permisos del SO y hardware nativo igual que el `Button` estándar de A2UI.
  - El contrato normativo de `action.module` exige **`call: "modulo.comando"`** (ej.: `"camera.capturePhoto"`, `"microphone.record"`, `"files.pick"`, `"location.locate"`), opcionalmente acompañado de `args`, `statusPath`, `resultPath`, `onResultEvent` y `requiresPermission`. Ejemplo completo:
    ```json
    {
      "id": "btnCam",
      "component": "ElurButton",
      "label": "Tomar Foto de Evidencia",
      "leadingIcon": "camera",
      "action": {
        "requiresPermission": { "permission": "camera", "statusPath": "/perms/camera" },
        "module": {
          "call": "camera.capturePhoto",
          "args": { "quality": 0.7 },
          "statusPath": "/capture/cameraStatus",
          "resultPath": "/capture/photo",
          "onResultEvent": "ops.hw.camera"
        }
      }
    }
    ```
