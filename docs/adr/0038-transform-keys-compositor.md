# ADR-0038 — Vocabulario de transforms de compositor (IR v8, R6.1)

## Estado

Aceptado — 2026-09-20.

## Contexto

R6.1: el framework prometía un fast path de animación (worklets/UI
thread) pero el vocabulario de estilos no tenía **ninguna** propiedad de
compositor — `scaleX`/`translateX`/`rotate` no existían en `StyleKey`.
Sin ellas, toda animación posible pasa por layout (Yoga) — el camino
más caro — y R6.2 (`UIThreadRunner`) no tiene propiedades que escribir
sin cruzar el bridge.

`opacity` ya existía (StyleKey + `view.alpha` / `el.style.opacity`).

## Decisión

Cinco claves nuevas en `StyleKey` y `STRICT_FLEXBOX_KEYS`:

| Clave | Unidad | Web (CSS) | Android (View) |
| --- | --- | --- | --- |
| `translateX`, `translateY` | unidad lógica | `transform: translateX/Y(px)` | `translationX/Y` × density |
| `scaleX`, `scaleY` | factor | `transform: scale(x, y)` | `scaleX/Y` |
| `rotate` | grados | `transform: rotate(deg)` | `rotation` |

### Post-layout en ambas plataformas

Las transforms son **propiedades de compositor**: no participan en el
layout. En web, `transform` no afecta flexbox; en Android, las propiedades
de View tampoco pasan por Yoga — el árbol de medida ignora la traslación/
escala/rotación visual. Semántica idéntica en los dos backends, como
exige el contrato común.

### Composición por clave en web

`update-style` llega **parcial por clave**, pero `transform` es una sola
propiedad CSS. El aplicador conserva las partes por clave en
`__elurTransform` del elemento y recompone en orden fijo
`translate → scale → rotate`. `null`/`undefined` retira la parte (los
transform-keys se procesan antes del skip de valores nulos — retirar una
parte es una escritura válida). En Android no hay composición: cada clave
mapea a su propiedad de View directamente.

### Propiedad única de valores animados (contrato R6.1)

Una clave transform escrita por un worklet del UI thread (R6.2) **no debe
escribirse también** por `update-style` desde JS — último-escritor-gana
pisa la animación en curso. Es error de la app, igual que en React
Native. Hoy es contrato documental; cuando exista UIThreadRunner el
runner podrá registrar propiedad y diagnosticar el conflicto.

## Alternativas descartadas

- **`transform: string` libre** (`"translateX(10px) rotate(45deg)"`):
  una sola cadena impide updates parciales por clave (un signal que anima
  `scaleX` pisaría el `translateX` escrito por otro) y la sintaxis CSS no
  es portable a nativo — habría que parsearla en Kotlin.
- **Pasar transforms por Yoga**: Yoga no tiene transforms — requeriría
  offset post-layout manual y divergiría del modelo web (donde transform
  no mueve a los hermanos). Mantenerlas post-layout es la semántica
  correcta en ambos mundos.
- **`matrix()`/transform completo**: vocabulario mínimo deliberado —
  cubre los casos de animación reales sin exponer orden de matrices.

## Consecuencias

- IR_VERSION 7 → 8 (vocabulario StyleKey ampliado).
- `strictStyles` acepta las 5 claves; fuera de strict siguen pasando
  best-effort (a backend que las ignore, no-op visual).
- R6.2 hereda las propiedades que un UIThreadRunner puede escribir sin
  bridge ni Yoga: estas 5 + `opacity`.

## Verificación

- `test-web-events.test.ts`: composición por clave parcial y retirada.
- `assembleDebug` verde (ramas Kotlin).
- strictStyles: las claves figuran en `STRICT_FLEXBOX_KEYS`.
