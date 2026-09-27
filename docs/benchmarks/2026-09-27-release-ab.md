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
|---|---|---|
| hermes-hbc | 475, 425, 316 | **425** |
| quickjs | 680, 465, 314 | **465** |

La primera corrida de cada serie paga cache frío post-install; las
medianas son comparables (~10% a favor de hermes — dentro del ruido con
n=3).

## Jank (dumpsys gfxinfo, ventana acumulada del proceso)

| engine | frames | janky | p50 | p99 | missed vsync |
|---|---|---|---|---|---|
| hermes-hbc | 3627 | 2 (0.06%) | 11ms | 27ms | 0 |
| quickjs | 532* | 0 (0.00%) | 7ms | 11ms | 0 |

\* ventana post-`gfxinfo reset` con 6 flings incluidos; su agregado
desde proceso-arranque: 1311 frames, 2 janky (0.15%).

## Memoria (dumpsys meminfo TOTAL PSS)

| engine | PSS |
|---|---|
| hermes-hbc | 101 MB |
| quickjs | 90 MB |

## Lectura honesta

- Ambos perfiles release corren feedstress sin jank medible (~0%).
- Hermes-hbc usa ~11% más PSS (heap + bytecode mapeado) — esperado.
- Cold start comparable entre engines con n=3.
- **No es evidencia R7.7 completa**: falta Perfetto (input→visible en
  release), energía (BatteryStats/PowerRails), réplicas alternadas con
  ventanas iguales, y n≥3 por métrica de frame — hoy solo cold start
  tiene n=3. Los números de arriba son el primer sondeo, no el claim.

Raw: `docs/benchmarks/raw/2026-09-27-release-ab/` (gfxinfo completo,
startup.txt, meminfo.txt).
