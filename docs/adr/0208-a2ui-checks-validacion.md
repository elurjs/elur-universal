# ADR-0208 — A2UI `checks`: validación y `invalid` semántico

Fecha: 2026-11-13 · Estado: aceptado

## Contexto

El catálogo A2UI declara `checks` en `TextField`, `CheckBox`,
`Slider` y `DateTimeInput` (`required`, `regex`, `length`, `numeric`,
`email`). El adaptador los ignoraba con un diagnóstico informativo y
las funciones de validación en posición de valor caían a
`sdui.a2ui.func` + `args.value` crudo. Un formulario A2UI no podía
marcar un campo inválido ni mostrar su mensaje.

## Decisión

### Expresiones de validación (ADR-0208)

`Expr` gana cinco ops puras, deterministas y totales:

- `{ required: Expr }` — rechaza null/undefined, string vacío o
  whitespace-only, array vacío.
- `{ numeric: Expr }` — número finito o string numérico no vacío.
- `{ email: Expr }` — string ≤ 254 con forma `local@dominio.tld`.
- `{ regex: [Expr, string] }` — test acotado:
  - patrón ≤ 256 chars, entrada ≤ 4096;
  - rechaza backreferences, lookarounds y grupos cuantificados
    anidados (heurística anti-ReDoS del motor embebido);
  - patrón inválido → `false` (nunca lanza).
- `{ length: { value, min?, max? } }` — longitud de string/array con
  cotas opcionales; otro tipo → `false`.

`validateExpr` valida aridad/forma. `collectRefs` sigue viendo el
`value` de `length` (la config no se trata como nodo Expr).

### Traducción A2UI

- `dynToExpr` mapea `required`/`numeric`/`email`/`regex`/`length` (en
  cualquier DynamicBoolean: checks, `when`, props).
- `withChecks(root, invalidTarget, checks, ctx, where)`:
  1. traduce cada check; un check desconocido emite
     `sdui.a2ui.check` y se ignora (no bloquea el formulario);
  2. escribe `invalid` en el nodo del campo:
     `{ not: check }` o `{ or: [not(check)…] }`;
  3. construye una cadena de `when`/`else` que muestra el mensaje del
     **primer** check que falla (texto `live:"polite"`, color de error);
  4. envuelve campo + mensaje en una `column` y mueve el `flex` del
     campo al wrapper para no duplicar el peso de layout.
- Se aplica a `TextField` (input), `CheckBox` (switch interno),
  `Slider` y `DateTimeInput`.

`invalid` ya se materializa como `aria-invalid` en web, estado
`isContentInvalid` en Android y `GTK_ACCESSIBLE_STATE_INVALID` en
Linux (ADR-0117): no hay opcodes ni cambios nativos.

## Límites declarados

- Las funciones de **formato** (`formatNumber`, `formatCurrency`,
  `formatDate`, `pluralize`, `openUrl` en valor) siguen fuera: dependen
  de locale/entorno y merecen una fase propia con `@elurjs/i18n`.
- `regex` es un subconjunto conservador; patrones con lookaround o
  backreferences se rechazan (fail-closed) aunque el motor los soporte.
- La validación es cliente-side: el host/agente debe revalidar.
- Los mensajes no se localizan; viajan tal cual del stream.
- El mensaje se muestra con un `when` anidado; la visibilidad efectiva
  incluye ancestros (el nodo interno puede conservar `display:flex`).

## Alternativas descartadas

- **Evaluar regex arbitrarias** — ReDoS en QuickJS/Hermes.
- **Validar solo en el host** — el renderer ya tiene el valor bindeado;
  el formulario debe dar feedback inmediato.
- **Un nodo de error por check** — duplicaría el árbol y mostraría
  varios mensajes; la cadena `when` muestra solo el primero.
- **Bloquear el submit desde el renderer** — la acción A2UI la decide el
  agente/app; el renderer expone `invalid` y el mensaje.

## Consecuencias

- Un formulario A2UI con `checks` marca el campo y muestra el primer
  error sin código de app.
- El agente puede confiar en `invalid` para deshabilitar su acción, pero
  el renderer no la bloquea.
- Las validaciones son reutilizables en SDUI (`when`/props) y en código
  `ui` mediante `evalExpr`.

## Verificación

- `tests/unit/test-sdui-expr.test.ts` — required/numeric/email/regex/
  length, rechazo anti-ReDoS y aridad.
- `tests/unit/test-sdui-a2ui.test.ts` — TextField con required+email:
  `invalid`, primer mensaje visible y cambio al editar.
- `tests/parity/sdui-a2ui.js` — qjs/Hermes: envelope válido, sin
  `sdui.a2ui.func`, `invalid` evalúa false/true con el email.
- `bun run typecheck` y suite unitaria.
