# ADR-0138 — Plantillas de fila `ui``` con `row.*` para la lista nativa

Estado: implementado — 2026-10-06. `repeat` gana `template` aditivo; el
IR guarda la plantilla en `list.renderItem` (ya existía para factories
por item — ADR-0014) con bindings `kind:"field"`. Sin bump de ABI.

## Contexto

La lista nativa de Android (RecyclerView) pedía la plantilla de fila como
**objeto IR escrito a mano** — Mareas usaba `repeat` con `ui``` para las
listas de scroll normal, pero para aprovechar la `list` virtualizada
había que construir nodos literales, justo lo que `ui``` existe para
evitar.

## Decisión

```ts
repeat({
    items: signal(puertos),
    key: (p) => p.id,
    template: (row) => ui`
        <row style=${{ backgroundColor: row.bg }}>
            <text>${row.name}</text>
        </row>`,
});
```

- **`row`** es un `RowRef`: proxy cuyas propiedades son `FieldRef` —
  `{ __elurField: "name" }` marcadores que `ui``` convierte en bindings
  `kind:"field"` sobre el item.
- **En prop/estilo**: `row.bg` liga esa clave al campo `bg` del item —
  cada fila recibe su dato sin closures por item.
- **En texto**: `${row.name}` genera la expresión de campo.
- **Guardas**: un `FieldRef` fuera de `template` lanza (no hay item
  ambiente); campos que colisionan con el registro de signals del
  `ui``` (`s3`, etc.) son rechazados — el espacio de nombres interno no
  es válido como campo.
- El `UIResult` de la plantilla se guarda en `list.renderItem` — el
  backend nativo lo usa como plantilla del RecyclerView y la lista web/
  SSR lo expande por item como antes.

## Alternativas descartadas

- DSL de strings (`"{{name}}"`): no tipa, no compone y rompe el
  tooling — `row.*` es un proxy con tipos.
- Plantilla como segundo arg de `repeat` (sin `template:`): ambiguo con
  el overload actual; la opción nombrada deja claro que es plantilla
  nativa, no render por item.

## Verificación (2026-10-06)

- `tests/unit/test-ui-dynamic.test.ts` (describe `repeat({template})`),
  `tests/parity/dx-authoring.js` (field refs en prop/texto, guardas).
- La semana de Mareas pinta la lista nativa con `ui``` — sin IR manual.
