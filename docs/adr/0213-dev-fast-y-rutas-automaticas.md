# ADR-0213 — `elur dev --dev-fast` y regeneración automática de rutas

Fecha: 2026-11-14 · Estado: aceptado

## Contexto

El loop de `elur dev` ya hacía watch → rebuild → push/relaunch, pero:

- cada rebuild Android generaba ES5 + HBC (Hermes) + QJSC (QuickJS) y
  los bundles de verificación on-device, aunque el host puede arrancar
  con source JS;
- `routes.gen.ts` había que regenerarlo a mano (`elur gen-routes`)
  tras crear/mover páginas, aunque el watcher detectase el fichero
  nuevo.

La auditoría P1.7 lo marcaba como deuda de DX.

## Decisión

### `--dev-fast`

Bandera de `elur dev` y `elur build --target android`:

- omite `gen:es5`/`gen:hbc`/`gen:qjsc`; el staging solo lleva
  `elurSignals.js` + `elurApp.js`, y la purga elimina `.hbc/.qjsc`
  viejos (el host usa su fallback a source JS);
- omite los bundles `elurEncParity` y `elurStress` (no son UI);
- no toca `gen-host-integration` ni el manifiesto de assets: permisos,
  módulos y hashes siguen siendo reales.
- Es incompatible con `--release`/`--require-hbc`/`--require-qjsc`
  (falla explícitamente): el carril rápido nunca produce un artefacto
  de release.

### Auto `gen-routes`

Antes de cada rebuild, `dev` comprueba si el entry tiene un directorio
`app/` con al menos un `page.ts`; si existe, ejecuta
`elur gen-routes --app <dir>` y luego el build. Sin `app/` (rutas
manuales) no toca nada. Un fallo de gen-routes se loguea y se conserva
el `routes.gen.ts` anterior; el build sigue y fallará visiblemente si
el archivo no compila.

El watcher ya re-escanea directorios, así que una página nueva dispara
rebuild + regeneración sin comando manual.

## Alternativas descartadas

- **Que `--dev-fast` sea el default** — un dev que olvide el flag
  podría distribuir un build sin bytecode; explícito es más seguro.
- **Omitir `gen-host-integration`** — permisos/módulos quedarían
  obsoletos si cambia un plugin durante el loop.
- **Regenerar rutas en cada cambio de cualquier fichero** — el guard
  `page.ts` evita crear un `routes.gen.ts` vacío en apps manuales.

## Consecuencias

- Loop Android más corto: sin Babel/hermesc/qjsc ni bundles de test.
- `routes.gen.ts` deja de ser un paso manual en file-based routing.
- El flag no cambia producción ni el APK de release.

## Verificación

- `elur build --target android --dev-fast` → staging con solo
  `elurSignals.js`/`elurApp.js`; manifiesto con 2 assets, sin
  `.hbc/.qjsc`.
- `elur dev --target web --app examples/mareas/entry.ts --dev-fast` →
  `routes.gen.ts` regenerado (3 rutas) y build web correcto.
- Suite unitaria, paridad y gates doc.
