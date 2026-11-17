# ADR-0211 — A2UI: formato localizado con formatters inyectables

Fecha: 2026-11-14 · Estado: aceptado

## Contexto

ADR-0208 cerró la validación A2UI, pero las funciones de formato
(`formatNumber`, `formatCurrency`, `formatDate`, `pluralize`) seguían
cayendo a `sdui.a2ui.func` + `args.value` crudo.

El core (`src/sdui`) no puede importar `@elurjs/i18n`: el paquete i18n
ya depende de `src/native/module`, y meterlo en el bundle SDUI
invertiría la dirección de dependencias y duplicaría datos de locale
(zonas, mensajes, reglas plurales).

## Decisión

### Ops de formato en `Expr`

Cuatro ops puras con config explícita:

- `{ formatNumber: { value, decimals?, grouping? } }`
- `{ formatCurrency: { value, currency, decimals?, grouping? } }`
- `{ formatDate: { value, format } }`
- `{ pluralize: { value, forms: { zero?, one?, two?, few?, many?, other } } }`

La evaluación delega en un `ExprFormatters` **inyectado por mount**
(igual que `actions`/`invoke`/`nav`); no hay setter global:

```ts
import { mountA2uiSurface } from "@elurjs/universal/sdui";
import {
    formatNumber, formatDate, selectPlural, LOCALE_DATA, matchLocale,
} from "@elurjs/i18n";

const ld = LOCALE_DATA[matchLocale(["es-ES"])!];
const surface = mountA2uiSurface(renderer, "agent", {
    format: {
        number: (v, o) => formatNumber(v, ld, {
            minFractionDigits: o.decimals,
            maxFractionDigits: o.decimals,
        }),
        currency: (v, o) => formatNumber(v, ld, {
            style: "currency", currency: o.currency,
            minFractionDigits: o.decimals,
            maxFractionDigits: o.decimals,
        }),
        // i18n v1 no parsea patrones TR35: la app mapea `format` a
        // dateStyle/timeStyle o implementa su parser.
        date: (v) => formatDate(Number(v), ld, { dateStyle: "short" }),
        plural: (n, forms) => forms[selectPlural(n, ld)] ?? forms.other,
    },
    mount: (m) => ({ destroy: () => rec.destroy() }),
    actions: a2uiActions({ onAction }),
    warn,
});
```

Sin registro hay un **fallback determinista** (sin locale):
- número: punto decimal y coma de miles (`1,234.5`), `decimals`/`grouping`;
- divisa: `1,234.50 EUR` (código, no símbolo);
- fecha: `YYYY-MM-DD` UTC;
- plural: `zero`/`one`/`other` (inglés simple).

Los formatters viajan en el **contexto de mount** (`IntentContext.format`
→ `LowerCtx` → `evalExpr`), no en estado global del proceso. Es el
mismo patrón que `actions`/`invoke`/`nav`; el core no depende del
paquete i18n y dos superficies pueden usar formatters distintos.

### A2UI

`dynToExpr` mapea las cuatro funciones del catálogo a las ops. Los
argumentos dinámicos que no son representables como config
(`decimals`/`grouping`/`currency`/`format` con `{path}`) emiten
`sdui.a2ui.func` y se ignoran o usan su default declarado.

`formatString` sigue interpolando solo paths (`${/x}`), no llamadas
anidadas (`${formatNumber(...)}`): límite del parser actual.

`walkExpr`/`collectRefs` recorren `value` y `forms` de estas configs,
no la config como nodo Expr; `validateExpr` exige `value` y los campos
obligatorios (`currency`, `format`, `forms`).

## Alternativas descartadas

- **Importar `@elurjs/i18n` desde `src/sdui`** — ciclo de dependencias y
  bundle SDUI con datos de locale/zonas.
- **Formatear solo en el servidor** — el renderer recibe streams A2UI
  del agente en vivo; el valor cambia en el cliente.
- **Intl** — QuickJS/Hermes no garantizan ICU; el perfil i18n del
  proyecto ya demostró que la salida debe ser JS puro.
- **Datos de locale duplicados en el core** — dos fuentes de verdad.

## Consecuencias

- Los cuatro formatos dejan de emitir `sdui.a2ui.func`; con i18n
  registrado la salida es idéntica en web/QuickJS/Hermes por locale.
- Sin i18n la salida es útil y determinista, pero no localizada
  (documentado en el ADR).
- El gateway/SSR también puede registrar formatters antes de evaluar
  envelopes en modo static.
- `@elurjs/i18n` v1 no parsea patrones TR35: la integración de ejemplo
  mapea `format` a `dateStyle`; un parser de patrones es una fase aparte.

## Verificación

- `tests/unit/test-sdui-expr.test.ts` — fallback, formatters inyectados,
  refs en `value`/`forms` y validación de config.
- `tests/unit/test-sdui-a2ui.test.ts` — Text con las cuatro funciones,
  sin `sdui.a2ui.func`, actualización reactiva de `n`/`count`.
- `tests/parity/sdui-a2ui.js` — qjs/Hermes: `formatNumber` agrupa y
  `pluralize` elige `other` (33 probes).
- `bun run typecheck` y suite unitaria.
