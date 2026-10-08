# ADR-0161 — Paridad `--screens`: deeplink nativo y alineación estructural de ids

Estado: implementado — medido en `visual-parity --linux --screens`
(`/ajustes` comunes=39, absorbidos=8, divergentes=13; `/puerto/a-coruna`
comunes=98, absorbidos=4, divergentes=20 — Mareas 390×844).

## Contexto

`--screens` repite la comparación de paridad sobre rutas distintas de
la inicial. Web las carga por SSR (`page.goto(url+ruta)`); Android las
abre por deeplink VIEW (`am start -d <scheme>://app<ruta>` →
`__elur_deeplink` → `router.push`, ADR-0013). Al aterrizar el carril en
Linux (`--deeplink`) la comparación por id crudo colapsó a `comunes=1`:
dos desalineamientos sistémicos, no bugs de render.

1. **Secuencias de id divergentes**. El SSR web monta la ruta como
   estado inicial y numera desde 1; el host nativo hace `router.push`
   sobre el stack ya montado (home) y sus ids **continúan** la
   secuencia del reconciler (la pantalla ajustes empieza en id=181).
   Los árboles siguen siendo isomorfos — el número no, y el contrato
   ADR-0013 es push (no replace), así que no hay side que "corregir".
2. **Hojas absorbidas**. Un `button` nativo absorbe TODOS sus hijos
   como label del widget (`g_absorbedByButton` en
   `elur_yoga.cpp`, `absorbedByButton` en `ElurRenderer.kt`) — no entran
   al árbol ni trazan rect. Web mantiene `button>text` como nodos
   separados (`data-elur-id` propio). En ajustes: 8 textos absorbidos
   → 48 nodos web vs 39 rects nativos con ids además solapados por el
   punto 1.

## Decisión

**`--deeplink` en el host Linux replica el contrato Android**: extrae
`path?query` del URI (`elur://app/ajustes` → `/ajustes`; scheme y host
se ignoran) y lo despacha a `__elur_deeplink` tras evaluar el bundle y
drenar jobs — el handler ya está registrado; el host no interpreta la
ruta. Sin deeplink el arranque no cambia.

**El runner realinea por estructura, no por id**
(`cli/parity-align.mjs::alignNativeToWeb`): empareja raíz↔raíz y,
recursivo, hijos i-ésimos — ambos colectores emiten orden de documento
(`querySelectorAll` DFS en web, DFS del árbol Yoga en el trace). Los
nodos nativos se reetiquetan al id web pareado; los hijos web de un
`button` sin hijos trazados en el host se marcan `absorbed` y salen de
la comparación (su geometría la cubre el rect del botón padre y las
capturas `--shots`); los nativos sin pareja quedan `nx<id>` y cuentan
como solo-nativo. La pantalla inicial conserva la comparación por id
exacta — con secuencias compartidas el matching por id reporta
`solo-*` más preciso que la realineación posicional.

Alternativas descartadas:

- **Navegación client-side en web** (`goto("/")` + `router.push`) para
  que las secuencias "continuaran" igual: no alinea — el contador web
  y el nativo divergen en los nodos absorbidos/filtrados de pantallas
  previas, y ata el carril a internals del cliente.
- **Deeplink como replace** en el router: rompe el contrato ADR-0013
  compartido con Android (push); el estado del stack no es lo que se
  compara — lo es la geometría de la pantalla.
- **Emitir `type` en el `[rect]` nativo** y emparejar type-aware:
  precisión extra innecesaria — las absorciones solo quitan hijos,
  nunca hermanos, así que el orden DFS ya desambigua; el coste era
  tocar ambos serializadores de trace.

## Consecuencias

- `visual-parity --linux --screens /,/ajustes,…` produce números
  comparables por pantalla; la misma realineación arregla el carril
  `--screens` de Android (mismo absorb, misma secuencia de ids).
- El reporte gana `absorbidos=N` — visibilidad del descuento en vez de
  contarlos como divergentes o solo-web.
- Divergencias estructurales reales siguen saliendo: excedentes de
  hermanos quedan `solo-*` y el resto compara por rect como siempre.
- Límite declarado: la realineación posicional asume isomorfismo de
  hermanos; una divergencia estructural en medio de una lista desplaza
  el emparejamiento de los siguientes (ruido acotado al subárbol, y
  la señal — nodos extra — es justo lo que el carril busca).
