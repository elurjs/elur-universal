# ADR-0052 — Harness de benchmarks reproducibles (capa DOM-free)

## Estado

Aceptado — 2026-09-21. Cubre la mitad medible-sin-dispositivo de V18;
la mitad nativa (presentación, energía, Perfetto) queda pendiente y se
documenta como tal.

## Contexto

La auditoría (V18) invalidó los benchmarks históricos: sin seeds,
sin entorno registrado, mezclando workloads y convirtiendo `1/p50` en
FPS. Regla 3 de AGENTS.md: *medición = cifra + fecha + entorno*.

## Decisión

`bun run bench` (`cli/run-bench.mjs` + `tests/bench/bench.js`):

- **Mismo binario de producción**: qjs con los bundles modernos,
  hermes con el pipeline real ES5 → hermesc -O → .hbc ejecutado.
- **Seeds fijas** (xorshift32 con semilla constante) — el corpus es
  idéntico en cada run y cada engine.
- **≥3 ejecuciones** por benchmark por engine (`--runs N`), muestras
  crudas conservadas en `bench-report.json`; la tabla muestra
  mediana + min/max — no promedios que oculten dispersión.
- **Entorno registrado**: commit, fecha ISO, host, versión de cada
  engine y formato bytecode (source vs hbc-99).
- **Fail-closed**: run sin marcador `BENCH-END`, exit≠0 o crash en
  salida = run fallido; el comando sale 1.
- **ops_per_update** reportado junto al tiempo — evidencia de
  move-mínimo (un reverse de 1600 emite 1599 ops) y de escalado O(n).

Workloads: `diff-reverse` (peor caso keyed), `diff-refresh`
(shallow-equal), `encode-ops` (ABI v5), `envelope-parse`, `router-match`.
Los diffs cronometran solo `items.value =` — el mount queda fuera.

## Qué NO mide (honestidad de alcance)

Apply a Views, vsync/presentación, memoria retenida, energía, startup,
GC bajo presión nativa. Esas cifras exigen dispositivo + Perfetto/
FrameTimeline en release — pendiente de V18-device, no sustituible
por este harness.

## Consecuencias

- Cualquier PR que toque diff/encode/envelope/router puede demostrar
  regresión o mejora con el mismo comando — las claims dejan de ser
  históricas.
- El presupuesto por escenario (aceptación V18) se fija cuando haya
  baseline de dispositivo; estos números son el baseline JS.
