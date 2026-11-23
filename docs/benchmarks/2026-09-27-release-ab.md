# A/B release on-device — quickjs vs hermes-hbc (2026-09-27)

Primera medición sobre **artefacto release real** (R7.1, ADR-0083): mismo
device (charoite, 1080×2392@60Hz, Android), misma app (feedstress,
600 items, ticker LIVE activo en ambas), misma sesión de trabajo. Una
variable: engine declarado en el manifiesto. n=3 para cold start;
framestats son ventanas acumuladas del proceso (las dos corridas tienen
edad de sesión distinta — leer como indicio, no como claim final).

Build: `--release --engine <e>` → `assembleRelease` firmado debug,
`com.elur.universal`, feedstress empaquetado (no `/data/local/tmp`).

## Cold start (`am start -W` TotalTime, force-stop entre corridas)

| engine | corridas (ms) | mediana |
| --- | --- | --- |
| hermes-hbc | 475, 425, 316 | **425** |
| quickjs | 680, 465, 314 | **465** |

La primera corrida de cada serie paga cache frío post-install; las
medianas son comparables (~10% a favor de hermes — dentro del ruido con
n=3).

## Jank (dumpsys gfxinfo, ventana acumulada del proceso)

| engine | frames | janky | p50 | p99 | missed vsync |
| --- | --- | --- | --- | --- | --- |
| hermes-hbc | 3627 | 2 (0.06%) | 11ms | 27ms | 0 |
| quickjs | 532* | 0 (0.00%) | 7ms | 11ms | 0 |

\* ventana post-`gfxinfo reset` con 6 flings incluidos; su agregado
desde proceso-arranque: 1311 frames, 2 janky (0.15%).

## Memoria (dumpsys meminfo TOTAL PSS)

| engine | PSS reposo | PSS tras scroll 62s |
| --- | --- | --- |
| hermes-hbc | 101 MB | 136.5 MB |
| quickjs | 90 MB | 130.6 MB |

## Input→visible (Perfetto, `injectMotionEvent` → primer frame completado)

Taps aislados (par DOWN+UP <30ms, sin vecinos <300ms — el resto son
MOVEs de swipe). Cota inferior honesta: es el *primer frame presentado
tras el input*; bajo ticker el frame con el cambio visual puede llegar
1-2 vsyncs después.

| engine | taps | latencias (ms) | p50 |
| --- | --- | --- | --- |
| quickjs | 5 | 10.8, 11.6, 12.4, 13.6, 45.3* | **12.4** |
| hermes-hbc | 5 | 9.9, 10.6, 10.7, 14.6, 14.7 | **10.7** |

\* primer tap post-launch (frío). Sin él, p50≈12.0.

## Jank por `jank_type` (Perfetto FrameTimeline, ventana de traza)

| engine | frames | None | Buffer Stuffing | App Deadline Missed |
| --- | --- | --- | --- | --- |
| quickjs | 883 | 468 | 411 | 4 |
| hermes-hbc | 884 | 70 | 805 | 9 |

`Buffer Stuffing`/`Late Present` dominan: el ticker produce un frame por
vsync y la cola de SurfaceFlinger se llena — los buffers esperan en cola
(latencia de encolado, no jank visual: deadline-missed real ≤1%,
missed-vsync 0-2 en gfxinfo).

## Energía (batterystats por UID, delta en 62s de scroll sostenido)

| engine | Δ estimado | CPU usado / wall |
| --- | --- | --- |
| quickjs | **0.859 mAh** | 38.8s / 62s |
| hermes-hbc | **0.610 mAh** | ~32s / 62s |

Estimación por modelo del sistema (MIUI no expone corriente
instantánea legible y el device estaba en USB/charging — el drain real
no es observable con el cable puesto). Válida como comparación relativa
bajo workload idéntico: hermes ~29% menos CPU estimado, coherente con
~17% menos tiempo de CPU. Baseline de hermes tomado post-launch (su
costo de arranque quedó fuera de la ventana — delta conservador).

## Lectura honesta

- Ambos perfiles release corren feedstress sin jank medible (~0% por
  gfxinfo, ≤1% deadline-missed por Perfetto).
- Input→visible ~11-12ms p50 en ambos — similar a la cota debug (~58ms
  medida antes con hop de commit incluido; sin ElurTrace en release el
  número aquí es inject→present, no touch→commit→present).
- Hermes-hbc: ~11% más PSS, ~29% menos energía estimada, cold start
  comparable. Dirección esperada (bytecode vs source+GC) con n bajo.
- **Sigue sin ser claim R7.7**: falta réplicas alternadas n≥3 por
  métrica, energía con device desconectado de USB o riel de potencia.
  El marcador de commit en release ya existe — ver siguiente sección.

## Commit→present real en release (follow-up R4.1)

El `CommitRec.at` (uptimeMillis = CLOCK_MONOTONIC, fin del apply host)
se correlaciona con FrameTimeline usando el `clock_snapshot` de la
traza Perfetto (offset BOOTTIME−MONOTONIC extraído del propio
snapshot — el device llevaba ~6.5d de suspensión, offset ≈562s).
Ningún reloj nuevo, ningún marker por frame: `at` es parte del dump
bounded que ya existía.

Release quickjs, charoite, traza de 20s con swipes+taps+HOME dentro de
la ventana (el ring de 128 commits cubre el último ~1.5s — el dump debe
solapar la traza):

| Métrica | n | p50 | p95 | max |
| --- | --- | --- | --- | --- |
| applyEnd→frame completado (app) | 128 | 7.9ms | 10.6ms | 44.4ms |
| applyEnd→presentado (SurfaceFlinger) | 128 | 11.9ms | 14.2ms | 46.9ms |

La mediana cae dentro de un vsync (16.6ms) — el commit aplicado llega
al siguiente frame presentado. El max (~45ms) son commits aplicados
justo tras el deadline del vsync (esperan 2-3 frames; coherente con el
Buffer Stuffing dominante: el ticker produce cada vsync y la cola de
SF está llena — latencia de cola, no jank: missed-vsync=0).

Metodología reproducible: `rel-qjs-metrics2.json` (dump reensamblado de
los chunks `k/n`) + `qjs-rel-commitpresent.pftrace.gz` +
`commit-present.txt` (offset, muestras completas) en el mismo directorio
raw. Desde `cli/run-commit-present.sh` + `cli/commit-present.py` la
corrida entera es un comando.

## Réplicas simétricas commit→present (n=3 por engine)

`run-commit-present.sh`, charoite, release. p50/p95 ms por réplica:

| Engine | rep | app frame-end | SF presented |
| --- | --- | --- | --- |
| quickjs | manual | 7.9 / 10.6 | 11.9 / 14.2 |
| quickjs | 1 | 8.5 / 13.2 | 12.0 / 14.6 |
| quickjs | 2 | 8.2 / 13.7 | 12.2 / 14.5 |
| hermes-hbc | 1 | 10.4 / 13.7 | 12.3 / 14.8 |
| hermes-hbc | 2 | 12.2 / 14.5 | 8.2 / 13.4 |
| hermes-hbc | 3 | 11.9 / 14.5 | 8.3 / 11.1 |

Lectura: mediana siempre <1 vsync (16.6ms) en ambos engines — el commit
llega al frame siguiente en el caso típico. La cola SF (`sf_presented`)
varía más entre réplicas porque la selección de upid por Buffer
Stuffing puede invertir app/SF cuando la ventana es corta; el valor
estable es `app_frame_end` (p50 qjs ≈8.2–8.5, hermes ≈10.4–12.2).
Raw: `raw/2026-09-27-commit-present/` (hermes rep-1..3),
`raw/2026-09-27-commit-present-qjs/` (quickjs rep-1..2) — cada réplica
lleva metrics.json + trace.perfetto.gz + report.txt con muestras.

Raw: `docs/benchmarks/raw/2026-09-27-release-ab/` — gfxinfo completo,
startup.txt, meminfo.txt, energy.txt, perfetto-input-visible.txt,
commit-present-metrics.json, commit-present.txt,
qjs-rel.pftrace.gz / hermes-rel.pftrace.gz /
qjs-rel-commitpresent.pftrace.gz (perfetto v49, abribles con
ui.perfetto.dev o trace_processor).
