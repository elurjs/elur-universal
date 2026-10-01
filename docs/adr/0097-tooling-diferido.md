# ADR-0097 — Tooling de plugins diferido: `create`, `add`, debugger, codec binario

Estado: **superado por ADR-0104 + ADR-0106** — `create`/`add`,
debugger (`elur debug` + traza runtime), codec binario opt-in
(`elur.binary-codec` sobre ring CESM) y `elur dev --json` están
implementados. 2026-09-30 (rev. 2026-10)

## Contexto

El spec §14.2 difiere cuatro piezas del ecosistema de plugins:

- `elur plugin create` — scaffold de un paquete plugin (def + dirs
  `src/` + `<platform>/` + `elur.plugin.json`).
- `elur plugin add` — instalar un plugin en la app (deps + registro
  explícito en el composition root).
- Debugger interactivo — inspección de commands/events en vivo.
- Codec binario opcional (D-K) — serialización binaria de args/results
  sobre el canal `callCommand` para payloads que hoy serializan JSON.

Hoy existen `manifest`, `check`, `sync`, `codegen` — la mitad
declarativa del ciclo de vida. Las cuatro piezas faltantes cierran la
experiencia de autoría, pero no son bloqueantes del contrato.

## Decisión

**Diferidos formalmente** — no se implementan en este ciclo:

- **`create`/`add`**: sin ecosistema de terceros publicando plugins
  (npm/AAR pendiente, §residual), el scaffold beneficia solo a
  `packages/*` internos — que ya están escritos. El costo de mantener
  plantillas correctas (3 paquetes) no compensa copiar `packages/kv`
  como punto de partida. Se reevalúa cuando se publique el primer
  plugin externo o crezcan los paquetes internos.
- **Debugger interactivo**: los canales ya son observables —
  `__elur_module_result`/`__elur_module_event` viajan por
  `postToJs`/`callHandlerWithString`, inspeccionables por logcat o un
  `postToJs` instrumentado. Un REPL/debugger dedicado espera al primer
  caso de depuración real que no resuelva el log.
- **Codec binario**: el canal JSON demostró ser suficiente para
  i18n/kv/location (args pequeños, resultados acotados). Los binarios
  grandes van por `{uri}`/handles (§4.1) — punto de extensión declarado
  en el spec, sin consumidor.

## Consecuencias

- `docs/propuestas/modulos-nativos.md` §14.2 y `ESTADO.md` ya los
  listan como diferidos — este ADR fija la decisión y los criterios de
  reactivación.
- Ninguno rompe compatibilidad al llegar: `create`/`add` son tooling
  nuevo, el debugger observa canales existentes, el codec sería
  extensión opt-in negociada por capability.
