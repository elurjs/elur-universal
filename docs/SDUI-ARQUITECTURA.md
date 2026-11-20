# Arquitectura código + superficie SDUI/A2UI

Cómo conviven código TypeScript compilado y superficies server-driven
en la misma app. Verificado contra `cli/create-app.mjs` (template sdui),
`src/sdui/client.ts`, `src/sdui/a2ui.ts` y `src/sdui/intents.ts`
(2026-11).

## El modelo: shell compilado + región viva

El shell (`src/entry.ts`, `src/app.ts`) es TypeScript compilado: chrome,
navegación, verificación de firma, estado de negocio. Dentro de él, una
o más regiones son documento:

```ts
let body: UIResult = ui`<column>…fallback…</column>`;   // región viva

ui`
    <column>
        ${chrome}          // compilado: barra, tabs, estado
        <column>${body}</column>   // vivo: se intercambia en caliente
    </column>
`;
```

La interpolación `${body}` es la costura literal: el documento
materializado monta como un sub-árbol más del árbol compilado.

## Los dos carriles vivos

**SDUI** — documento completo firmado:

```ts
const res = await fetchServed({
    url: gateway, doc: "home",
    profile: { platform, ir: IR_VERSION, sdui: SDUI_VERSION },
    transport, verify,
    policy: { requireSig: true, trustedSigners, seqs },
});
const mounted = materializeServed(res, {
    actions: { emitAction: (args) => … },
});
body = mounted;   // {document, signals, handlers} — mismo shape que ui``
```

**A2UI** — mensajes incrementales sobre una superficie:

```ts
const surface = mountA2uiSurface(renderer, surfaceId, {
    actions: a2uiActions({ onAction, onFunction }),
    mount: (m) => { body = m; },
});
for (const m of msgs) surface.apply(m);
// updateDataModel + append:true = parche O(1) in-place, sin remount;
// updateComponents / createSurface = remount estructural.
```

## Puente de datos — las dos direcciones

**Documento → código**: los intents `{emit:"nombre", args:{…}}`
(`src/sdui/intents.ts` — requiere `"emit"` en `requires.intents` del
envelope) aterrizan en `emitAction`. Ahí corre lógica real:

```ts
emitAction: (args) => {
    if (args.name === "ir-a") void router.push(String(args.destino));
    if (args.name === "comprar") void checkout(args.sku);
},
```

**Código → documento**: `updateDataModel` con `append:true` escribe en
el dataModel (parche O(1); los `{ref:"path"}` del doc se repintan
solos), o escritura directa en `mounted.signals` para señales
declaradas del doc. El loop completo:

> doc emite → tu lógica resuelve → reescribes el dataModel del doc —
> sin remount, sin release.

## Patrones de composición

1. **Doc como ruta entre rutas de código** — `defineRoutes` mezcla
   componentes compilados y páginas que materializan un doc; `href`
   navega entre ambos; el doc pide navegación por `emit` →
   `router.push`.
2. **Doc embebido en una página de código** — la región viva es una
   sección (banner de campaña, card promocional) dentro de un árbol
   compilado con sus propias signals.
3. **N regiones vivas** — varios `doc`/`surfaceId` coexisten, cada uno
   con su ciclo de publicación y rev.
4. **Fallback compilado** — el body arranca como `` ui` `` estático;
   solo se reemplaza tras verificar firma (`Ed25519 FAIL` → el shell
   decide, eso es código).

## Estado y frontera

- Signals del doc (`set`/`send`/máquinas de estado) viven **dentro**
  del documento; signals de la app viven en el código. El doc los
  expone al código solo vía `emit` (o `mounted.signals` si el código
  insiste — el contrato limpio es emit→acción→dataModel).
- **El doc es dato**: solo nodos del catálogo (`sdui_catalog`) — no
  puede contener componentes TypeScript. La composición va al revés:
  el código contiene regiones de doc.
- `TRUSTED_SIGNERS` + `requireSig`: el código solo monta superficies
  firmadas por `keys/app.key` del propio proyecto. El shell es el
  perímetro seguro; dentro de él la región cambia tantas veces como el
  servidor (o el agente por MCP) publique.

## Responsive

Ver `docs/RESPONSIVE.md` — el style del doc corre en el mismo Yoga del
host (flex/%/wrap/columns intrínsecos) y el viewport entra al doc por
signals/`updateDataModel` alimentados desde el código.
