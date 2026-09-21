# ADR-0036 — Data por entry en navegación SPA + endpoint `/__elur-js/data` (R3.6)

## Estado

Aceptado — 2026-09-20.

## Contexto

`createScreenHost` recibía `opts.data` (el JSON del script `elur-data`
que serializa el SSR) y lo pasaba como `ctx.data` a **toda** factory de
**toda** entry renderizada. El SSR solo corrió el loader de la entry top
(`meta.dataPath` → `load()`), así que:

- Una navegación SPA a una ruta con `page.data.ts` recibía la data de la
  página *anterior* — data equivocada, no data fresca.
- Las entries por debajo del top en el stack servido recibían la data
  del top.
- No existía forma de ejecutar el loader en navegación cliente: el
  `load()` de `page.data.ts` es código de servidor (puede tocar DB/fs —
  no corre en el browser ni en el motor embebido).

## Decisión

### 1. `data` pertenece a una sola entry (`dataUrl`)

`ScreenHostOptions.dataUrl` declara a qué URL pertenece `data`
(`nav.current.url` del payload SSR). `renderEntry` lo consume una sola
vez — la entry cuyo `match.url === dataUrl` lo recibe; el flag
`ssrDataConsumed` impide reuso. Sin `dataUrl`, la primera entry
renderizada lo consume (compat con callers que no conocen el URL).

### 2. `loadData` — hook por entry (DOM-free)

```ts
loadData?: (args: {
    url: string;
    params: Record<string, string | string[]>;
    query: Record<string, string>;
    dataPath?: string;
}) => Promise<unknown>;
```

Cuando una entry con `meta.hasLoader` no consumió la data SSR, el host
await `loadData` antes de invocar la factory — `ctx.data` es siempre la
data *de esa entry*. El hook es inyectado porque `fetch` no existe en
los motores embebidos (screen-host sigue DOM-free):

- **Web** (`hydrate.ts`, `targets/web/main.ts`): `GET /__elur-js/data?url=…`
  → `{ data }`. Respuesta no-ok → `undefined` (la página renderiza sin
  data, degrada).
- **Nativo**: sin hook → `ctx.data = undefined`. Los loaders son
  concepto SSR; la app nativa fetchea su data por otros medios.

### 3. Endpoint `GET /__elur-js/data?url=<path+query>`

`kit-ssr` resuelve `matchRoute` sobre la URL objetivo, importa
`route.dataPath` y ejecuta `load({ params, searchParams, request })` —
mismo contrato de argumentos que el render SSR. Responde
`Response.json({ data })`. Sin loader → `{ data: null }`; sin match →
404; loader que lanza → 500 `{ error }`.

No corre guards del router — la navegación ya los ejecutó en cliente
(router.push) antes de montar la entry.

## Alternativas descartadas

- **Correr `load()` en el cliente via importer**: `page.data.ts` es
  código de servidor — rompería en cuanto tocase DB/fs/secrets.
- **Re-fetchear el documento completo**: descartar el DOM servido para
  leer `elur-data` vuelve la navegación SPA en navegación de documento —
  exactamente lo que el router cliente existe para evitar.
- **Cachear data por URL en el host**: el endpoint ya puede responder
  con cache headers si el loader lo requiere; el host no inventa
  política de frescura — cada montaje fetchea, cada pop reusa la
  instancia viva (no re-fetchea).

## Consecuencias

- `ctx.data` es correcto por entry: SSR-servida, fetcheada, o undefined.
- Una request extra por entry con loader en SPA — igual que Remix/Next.
- `elur-data` en el HTML sigue siendo la vía rápida para la entry
  servida (cero fetch en hidratación).

## Verificación

- `test-screen-host.test.ts`: data SSR consumida una vez; entry con
  loader fetchea; entry sin loader → undefined.
- `test-kit-ssr-universal.test.ts`: endpoint devuelve `{data}` del
  loader, `{data:null}` sin loader, 404 sin match.
- `tests/parity/data-entry.js`: el contrato corre en QuickJS-ng y
  Hermes (screen-host es DOM-free — el fetch vive en el backend).
