# ADR-0168 — `stateStyle` en Linux: pseudo-estados GTK en el provider del nodo

Estado: implementado — verificado en máquina real con
`examples/statestyle` (hover→teal+underline+bold, pressed→rojo/bg+transform).

## Contexto

ADR-0131 define `stateStyle={{pressed:{…},hovered:{…},…}}`: variantes
visuales por estado que **nunca re-layout** y cuyo cambio **no cruza el
puente JS**. Web lo materializa en una hoja gestionada con selectores
`:active`/`:hover`/`:focus-visible`/`[aria-selected]`/`[aria-disabled]`
y `!important` (el estilo base viaja inline). Android lo compila a
StateListDrawable/ColorStateList/StateListAnimator.

En GTK4 el modelo web aplica casi directamente: el aplicador ya monta
un `GtkCssProvider` por nodo con una clase única `.elur-n<ID>` — los
estados son pseudo-clases CSS nativas del toolkit.

## Decisión

Cada estado del spec compila a una regla `.elur-n<ID>:<pseudo>{decls}`
en el MISMO provider del nodo, emitida tras la regla base en orden de
prioridad creciente del contrato (`selected < hovered < focused <
pressed < disabled`) — a igual especificidad gana la última fuente,
exactamente el mecanismo de la hoja web. Sin `!important` (no existe en
GTK CSS, y no hace falta: `.cls:pseudo` siempre gana a `.cls`).

Mapeo de estado → pseudo-clase GTK:

| Contrato | GTK CSS | Nota |
| --- | --- | --- |
| `pressed` | `:active` | idéntico a web |
| `hovered` | `:hover` | GTK solo lo aplica con puntero — equivale al `@media(hover:hover)` de web gratis |
| `focused` | `:focus-visible` | GTK4 soporta el flag |
| `selected` | `:selected` | **aproximación**: `GTK_STATE_FLAG_SELECTED` solo se fija en widgets con selección propia (list rows); en widgets arbitrarios la regla se emite pero no dispara — igual que `hovered` en Android sin puntero |
| `disabled` | `:disabled` | dispara con `gtk_widget_set_sensitive(false)` — la prop `disabled` ya lo hace |

Claves `STATE_STYLE_KEYS` → declaración CSS: camelCase→kebab directo
(color, backgroundColor, opacity, border*, borderRadius, textDecoration,
fontWeight, fontStyle, letterSpacing) y los transforms
(`translateX/Y px`, `scale(x,y)`, `rotate deg`) con la misma composición
que `composeTransformCss` — GTK4 acepta esa sintaxis de funciones.

Divergencia registrada: `letterSpacing` figura como unitless en la hoja
web y el navegador descarta la declaración (`letter-spacing:3` no es un
length válido); Android sí lo aplica. Linux emite `px` — paridad con el
host que aplica. Si el contrato aclara que es px, web lo arregla y las
tres coinciden.

## Consecuencias

- El estado lo resuelve GTK en composición — cero latencia y cero
  mensajes JS (paridad StateListDrawable).
- Un nodo con solo `stateStyle` y sin estilo base igualmente genera el
  provider (la regla base vacía se omite).
- `update-props stateStyle` reemplaza el objeto — `applyVisualCss`
  regenera provider completo, igual que el rebuild de la hoja web.

## Limitaciones declaradas

- `selected` es aproximación (arriba) — el flag no existe fuera de
  vistas con selección; la semántica select/ADR-0117 lo cableará cuando
  aterrice.
- La cascada de propiedades distintas entre estados sigue CSS puro
  (pressed{color} + disabled{opacity} aplican ambas) — igual que web.
