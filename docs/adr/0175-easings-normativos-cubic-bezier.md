# ADR-0175: Easings con nombre normativos (cubic-bezier CSS exacta)

Fecha: 2026-10-13 · Estado: aceptado

## Contexto

El mismo nombre de easing evaluaba a curvas **distintas** por
plataforma:

- **Web**: la cadena llega al navegador → cubic-bezier exacta de CSS
  Easing L1.
- **Runner JS** (`src/animations/runner.ts`): polinomios de
  aproximación (`ease`→smoothstep, `ease-in`→t², `ease-out`→1-(1-t)²).
- **Linux** (`animEase`): otras aproximaciones (`ease-in`→t³,
  ease-in-out→cúbica simétrica por tramos).
- **Android** (`navInterpolator`): interpoladores de plataforma
  (Decelerate/Accelerate/AccelerateDecelerate/Overshoot) — familias
  distintas a las curvas CSS.

Consecuencia: a igual progreso t, la interpolación divergía entre
plataformas — exactamente lo que el estándar prohíbe (paridad
comportamental, no solo geométrica).

## Decisión

Tabla normativa única (misma constante en los cuatro evaluadores):

| Nombre | cubic-bezier |
| --- | --- |
| `linear` | (0, 0, 1, 1) |
| `ease` | (0.25, 0.1, 0.25, 1) |
| `ease-in` | (0.42, 0, 1, 1) |
| `ease-out` | (0, 0, 0.58, 1) |
| `ease-in-out` | (0.42, 0, 0.58, 1) |
| `spring` | (0.34, 1.56, 0.64, 1) — curva Elur ADR-0165 |

Evaluación: resolver x→y de la bezier paramétrica exacta
(Newton-Raphson + bisección en `src/animations/easing.ts`, solver por
bisección en `bezierY` de Linux, `PathInterpolator` en Android — el
framework de Android resuelve la bezier de verdad, no una
aproximación). `spring` usa PathInterpolator también: su y puede
salir de [0,1] (overshoot real en vez de OvershootInterpolator).

Default ante nombre ausente/desconocido: **ease-out** (default
histórico del runner; documentado en `easingFn`).

No cambia el wire (el nombre/literal viaja igual) → sin bump de
versión. Cambia el valor interpolado en cada instante — fix de
convergencia, aceptado por definición del estándar.

## Verificación (2026-10-13)

- `tests/unit/test-easing.test.ts`: 7 tests — tabla de constantes,
  muestreo normativo (valores del solver = los que produce un
  navegador), overshoot de spring, literal cubic-bezier, default.
- `tests/parity/worklet.js`: 4 aserciones nuevas muestrean
  `ease-out`/`ease-in`/`spring`/`cubic-bezier(...)` a través del
  runner real — 82/82 en qjs y hermes.
- Linux rebuild + TCK host 35/35+17/17; Android rebuild + install en
  Xiaomi verde.

## Alternativas descartadas

- **Mantener interpoladores de plataforma**: eran la divergencia
  medida — PathInterpolator da la curva exacta gratis.
- **`spring` como física real por nombre**: el descriptor `spring`
  físico ya existe vía `withSpring`; el easing con nombre es la curva
  fija ADR-0165 — renombrarlo rompería el wire.
