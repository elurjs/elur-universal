# ADR-0043 — Aplicador DOM único con estrategia create/adopt (V09)

## Estado

Aceptado — 2026-09-20.

## Contexto

`src/backends/web` tenía **dos aplicadores casi copia**: `applyDisplayOp`
(mount) y `applyHydratingOp` (hidratación). Cada fix de uno no llegaba al
otro — divergencias medidas por la auditoría:

- Hydrate no registraba listeners: `detach-event` solo quitaba un
  atributo (el listener seguía vivo) y `delete-node` no purgaba.
- `scroll` hidratado entregaba el Event DOM crudo, no `{y,vh}`
  normalizado (ADR-0033) — y sin reporte inicial del viewport.
- El fallback `create-node` de hydrate no aplicaba los defaults del
  contrato Yoga (`position:relative` containing block, `data-elur-name`,
  marker de scroll-view, height del shell).
- El serializador SSR emitía `translate-x:10px;scale-x:2px;rotate:45px`
  — claves transform como props CSS ordinarias con px — en vez del
  `transform` compuesto que mount produce (ADR-0038). Primera pintura
  divergente.
- `materializeShell` de mount creaba siempre un `<nav>` nuevo (un
  segundo `update-props` shell duplicaba la tabbar); el de hydrate
  adoptaba el servido.
- `update-text` de mount era incondicional — regeneraba el Text child
  aunque el valor fuese idéntico (mutaciones extra al hidratar).
- Adopción hacía `querySelector` por create-node (O(n×dom)) y el
  `data-elur-name` barría el idMap linealmente por nodo (O(n×ids)).

## Decisión

### 1. `applyDomOp(op, ctx)` — un solo switch

`DomApplyCtx` lleva `{elementMap, handlers, container, listeners, idMap,
adopt, hydrated}`. `adopt` activa la estrategia de hidratación
(buscar `[data-elur-id]` antes de crear); `hydrated()` gatea las
transiciones nav-* durante el replay inicial. Todo lo demás — update-,
insert/remove/move/delete, attach/detach con registry, platform-views —
es literalmente el mismo código para ambos modos.

### 2. Rendimiento de la adopción

- `ctx._adoptIndex`: `Map<id, element>` construida una vez con un solo
  `querySelectorAll` — adopción O(1) por nodo.
- `ctx._nameById`: mapa inverso del idMap construido una vez — el
  `data-elur-name` de debug ya no barre el mapa por nodo.

### 3. Reglas semánticas compartidas

- `composeTransformCss` + `TRANSFORM_STYLE_KEYS` viven en `ir/schema.ts`
  (DOM-free): el backend web y `html-applicator` componen `transform`
  con la misma regla — el HTML servido coincide con el estilo que el
  cliente aplicaría.
- El aplicador SSR emite `position:relative` por nodo — mismo default
  de containing-block que mount (los hijos absolute anclan al padre).
- `materializeShell` único: adopta `<nav data-elur-tabbar>` si existe,
  lo crea si no; enlaza handlers en ambos casos.
- `update-text` con guard de igualdad en ambos modos.

## Consecuencias

- ~345 líneas duplicadas eliminadas de `hydrate.ts` (mapEvent, mapType,
  applyStyle, UNITLESS, materializeShell, applyHydratingOp).
- Toda futura corrección del aplicador aplica a mount e hidratación a
  la vez — la clase entera de divergencias queda cerrada.
- Tests: `test-hydration-universal` (0 nodos añadidos/eliminados al
  hidratar — la métrica de adopción perfecta), `test-a11y` (transform
  compuesto en SSR), E2E 4/4.
