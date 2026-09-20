# ADR-0029 — Commit de render latest-wins en ScreenHost

Estado: aceptado — 2026-09-20

## Contexto

`ScreenHost.sync()` es async: el `effect` del router la dispara en cada
cambio de stack y el render de una pantalla pasa por awaits (loader del
componente, factory, importer de layouts). Sin serialización ni chequeo
de vigencia, dos syncs interleaban libremente. El caso reproducido (F07):
push a ruta con loader lento + push a ruta rápida → la rápida monta y se
convierte en top; cuando el loader lento resuelve, su sync continuaba,
hacía `attach` y `emit(nav-push)` de la entry vieja — el render obsoleto
ganaba a la ruta actual (`topEntry` quedaba en la pantalla equivocada).

Había además una segunda fuga latente: dos syncs concurrentes con el
mismo top lanzaban DOS `renderEntry` para la misma entry — la segunda
instancia sobrescribía a la primera en `instances` sin dispose.

## Decisión

1. **Latest-wins en el punto de commit.** Tras el `await` del render,
   `sync()` verifica que la entry siga siendo el top actual del stack
   (`router.stack.value[len-1] === top`). Si ya no lo es, no se emite
   attach ni op `nav-*` para ella.
2. **Destino del render obsoleto según el stack**: si la entry sigue en
   el stack (quedó debajo de la nueva top), la instancia se conserva en
   `instances` — un pop posterior la reutiliza con estado intacto. Si ya
   salió del stack (replace), se destruye ahí mismo: ningún sync
   posterior la registró y quedaría huérfana.
3. **Dedupe de renders en vuelo**: `inFlight: Map<entryId, Promise>` —
   dos syncs por el mismo top comparten el mismo `renderEntry`; la
   instancia se crea una sola vez.
4. `settled()` sigue drenando `pending` para tests/hidratación; el
   trabajo viejo se espera pero **no commitea**.

## Alternativas descartadas

- **Serializar sync() entero** (cola estricta): un loader lento bloquea
  todas las navegaciones siguientes — un guard/factory lento congelaría
  la app. Los renders pueden ir en paralelo; lo que se serializa es el
  commit, vía el chequeo de vigencia.
- **Generación/epoch numérica por navegación**: equivale al chequeo
  contra el stack actual; la comparación por identidad de entry es más
  directa y no introduce estado nuevo. La generación formal llegará con
  `RuntimeSession` (D05/R6).
- **Cancelar el render en vuelo** (AbortController): no existe en
  QuickJS; y una instancia válida de una entry aún en stack es trabajo
  reutilizable, no desperdicio.

## Consecuencias

- Un render tardío nunca desplaza a la pantalla actual: el último commit
  de navegación es el que manda (latest-wins).
- Pop a una pantalla cuyo render terminó "tarde" la muestra al instante
  con su estado — la instancia quedó cacheada, no descartada.
- Entry fuera del stack con render tardío → destroy inmediato: no hay
  instancias huérfanas ni subárboles vivos fuera del modelo.
- Sin cambio de wire ni de `NAV_STATE_VERSION`: las ops `nav-*` se emiten
  igual; cambia QUE no se emiten para renders obsoletos.
- Tests: `test-screen-host.test.ts` — "loader lento resuelto tarde no
  pisa la top actual".
