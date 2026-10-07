# ADR-0150 — `sticky`: pin de hijos de scroll-view al borde superior

Estado: implementado — 2026-10-07. Sin cambio de Display List ABI
(viaja por `update-props`, precedente `scrollTop`/ADR-0148) ni del
vocabulario de Yoga — sticky no es una posición de layout: es un
ajuste visual post-layout, como `transform` (ADR-0038).

## Contexto

`PENDIENTES.md` declaraba la deuda: *`sticky` — requiere posición de
scroll en layout*. La premisa era que Yoga tendría que conocer el
offset del scroll para emitir rects. Re-examinado, eso es falso:
`position:sticky` de CSS **no afecta el layout de los siblings** —
el elemento conserva su slot en flujo y solo recibe un desplazamiento
visual mientras está pineado. Es exactamente la categoría de
`transform`/`opacity`: propiedad de compositor aplicada post-layout.
El canal scroll→layout nunca hizo falta; lo que hace falta es que el
host aplique una traslación en su propio tick de scroll.

## Decisión

### Prop (update-props, exact/exact)

`sticky?: number | boolean` — `number` = umbral en unidades lógicas
desde el borde top del `scroll-view` ancestro donde el nodo se pinea;
`true` = 0; `false`/`null` retira. Solo válida sobre descendientes de
`scroll-view` (CSS: el scrolleable más cercano). Fuera de uno es no-op.

### Por qué prop y no style

`position` ya es clave de style con vocabulario `{relative, absolute,
static}` que alimenta Yoga en nativo — un valor `sticky` llegaría al
árbol Yoga como inválido. Por `update-props` la clave jamás toca Yoga
ni el runner de estilos: los backends siguen siendo aplicadores puros
y la decisión es declarativa, no estructural.

### Web + SSR

`position:sticky` + `top:<thr>px` — CSS resuelve el offset, el clamp
al containing block y el stacking sola. El SSR serializa el mismo par
(position/top inline) — el markup hidrata idéntico a lo que la prop
aplicaría post-mount.

### Android

`ElurScrollView.stickyViews: WeakHashMap<View, Float>` (umbral en px
físicos; weak para que un hijo removido salga solo). En
`onScrollChanged`/`onLayout` corre `applySticky()`:

- `top` del hijo en coords del contenido = suma de `view.top` por la
  cadena de padres hasta el scroll-view (los margins ya están en `top`;
  `translationY` no lo altera — no hay feedback loop).
- `offset = clamp(scrollY + thr − top, 0, parentH − v.top − v.height)`.
  El clamp superior es la caja del padre directo — equivalente al
  containing block de CSS (un hijo directo clampea contra el rango
  total del contenido).
- Aplica `translationY = offset`; con `offset > 0` sube `translationZ`
  a 1 para pintar sobre los siblings siguientes (CSS sticky crea
  stacking context) y lo restaura a 0 al soltar — el solape solo
  existe mientras está pineada.

El wiring: `ElurRenderer.stickyThresholdPx` guarda el umbral por nodo;
`wireSticky` resuelve el `ElurScrollView` ancestro caminando la cadena
de padres — al aplicar la prop y en cada `applyLayout` (la prop puede
llegar antes de `insert-child`; el retry es un map-lookup por nodo).

## Alcance y límites declarados

- **Solo `scroll-view`.** Las listas (`materialization:"host"` y
  js-virtual) rematerializan filas — un header sticky dentro de ellas
  requiere `scrollFx`/worklets (ADR-0087) o decoración de ItemView;
  queda diferido.
- **Solo pin al top.** `bottom`/horizontal no entran al vocabulario
  (sin consumidor).
- **No compone con `transform.translateY` ni con el style `top` del
  mismo nodo** — ambos escriben la misma propiedad visual; el último
  escritor gana. En web `top` comparte la propiedad CSS.
- RTL no afecta: el pin es vertical sobre el borde superior.

## Verificación

- `tests/unit/test-sticky.test.ts`: la prop viaja por `update-props`;
  web aplica `position:sticky;top`; retirarla restaura `relative`;
  el SSR serializa `position:sticky;top:Npx` en el markup.
- `tests/parity/sticky.js` (qjs + Hermes): la prop atraviesa el
  reconciler intacta y el aplicador SSR emite el equivalente CSS.
- Android: `applySticky` cubierto por compilación + wiring en
  `applyLayout`; la verificación visual corre con el protocolo de
  Mareas (captura ambos targets).
