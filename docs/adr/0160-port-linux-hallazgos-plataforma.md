# ADR-0160 — Port Linux: wire locale-invariante, alias de fuentes en host y semántica del `--trace`

Estado: implementado — medido en paridad web↔linux (divergentes
≈100 → 13, `solo-linux` 12 → 0).

## Contexto

El host GTK4 (`targets/linux`) es la primera segunda plataforma
nativa: falsó la abstracción `ElurBridge` y sacó a la luz clases de
divergencia que Android no exhibía. Tres decisiones de plataforma
con alternativas descartadas quedan registradas aquí — el resto del
inventario de hallazgos (ownership GTK, `edgeOf`, leaf padding,
`G_APPLICATION_NON_UNIQUE`, viewport-0, medida Pango con wrap) vive
en `targets/linux/README.md` §"Hallazgos de port".

## Decisión

### 1. El wire del host es locale-invariante — `g_ascii_*`, no `setlocale`

`gtk_init` fija `LC_ALL` al locale del usuario. Bajo `es_ES` esto
corrompe **en ambas direcciones**:

- **Formateo**: `printf("%.4g")` emite `1,5` → el parser CSS de GTK
  descarta la propiedad entera (`border: 1,5px` → pills sin borde) y
  los envelopes JSON de eventos quedan inválidos (`{"x":1,5}`).
- **Parseo**: `strtod` **traga comas ajenas** como separador decimal
  (`"700,\n…"` consume la `,`) → el mini-JSON de `elur_modules`
  rechazaba `fonts.json` válido (fallo solo dentro del proceso GTK —
  un test aislado del parser con `LC_ALL=C` pasaba).

Alternativa descartada: `setlocale(LC_NUMERIC, "C")` como fix único —
`gtk_init` **re-fija** `LC_ALL` sobre él (queda como defensa temprana
en `main`, no como garantía).

Decisión: **todo número del wire se procesa con funciones
locale-independientes** — `g_ascii_strtod` en el parser JSON,
`g_ascii_dtostr` en envelopes de eventos, `cssNum`/`num` con
coma→punto como segunda red en CSS y `[rect]`. La representación
i18n vive en JS (paquete i18n); el host solo formatea/parsea wire.
Regla para hosts futuros: jamás `strtod`/`printf` de locale sobre el
wire.

### 2. Alias de fuentes declarada→real en el host, no en fontconfig

ADR-0135 deja que la app declare familias lógicas (`"Mareas Serif"`)
mapeadas a archivos (`DejaVuSerif.ttf`). En Linux:
`FcConfigAppFontAddFile` registra cada cara (la familia real pasa a
existir en el proceso) — verificado por `FcFontMatch`. Pero el alias
**declarada→real** mediante reglas `<match>`/`<alias>` inyectadas con
`FcConfigParseAndLoadFromMemory` **no aplica**: parsea OK pero el
sustituto no se usa en `FcFontMatch` (probado con programa mínimo —
`"Mareas Serif"` resolvía a la primera familia del fallback, nunca a
la registrada).

Alternativas descartadas: `<alias>` canónico y variantes de
`<match>`/`qual`/`binding` (todas parsean, ninguna sustituye);
escribir un archivo de config en `~/.config/fontconfig` (muta estado
del usuario, fuera de scope del host).

Decisión: el mapa declarada→real vive en el host
(`elur_fonts::resolveStack`) y se aplica al emitir `font-family` CSS —
la primera familia del stack se reescribe citada
(`"Mareas Serif",…,serif` → `"DejaVu Serif",…,serif`) y el resto
queda de fallback. Determinista, sin estado fuera del proceso, y el
widget nunca ve el nombre lógico. Medido: Δw de textos 16–52px →
≤4.4px.

### 3. `--trace` omite nodos `display:none` — semántica del colector

El colector web de `visual-parity` filtra `cs.display === "none"`
(sin caja). `dumpRects` volcaba todos los nodos del árbol Yoga —
12 nodos fantasma (`0,0,0,0`) sin equivalente web
(`solo-linux=12`). Decisión: `dumpRects` salta nodos
`YGDisplayNone` (y su subárbol — sus hijos tampoco tienen caja) —
la comparación web↔linux queda 1:1 (`solo-linux=0`).

Consecuencia para hosts futuros: el árbol de comparación del
`--trace` es **post-display**, no el árbol IR completo — mismo
criterio que `getBoundingClientRect` no reporta.

## Consecuencias

- `visual-parity --linux`: `web=168 / linux=168 / comunes=168 /
  divergentes=13 / solo-linux=0` (Mareas 390×844). Residuo
  declarado: grid de px de Yoga (ceil de medidas de hoja vs floor de
  contenedores — `PointScaleFactor` default 1.0 igual que Android) +
  medida natural de `GtkEntry`.
- CI: job `linux` en `ci.yml` — build GTK4 + smoke bajo xvfb
  (registra fuentes, monta la app, ≥100 rects, cero crash).
- Los `g_ascii_*` ya eran la práctica implícita en el parser; queda
  como regla explícita para cualquier host nuevo.
