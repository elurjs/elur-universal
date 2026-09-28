#!/usr/bin/env python3
"""cli/commit-present.py — correlación commit→present para R7.7.

Cruce de dos evidencias con relojes distintos:
  · ElurMetrics `recentCommits[].at` — uptimeMillis() (CLOCK_MONOTONIC)
    al final del apply host (ADR-0084).
  · Perfetto FrameTimeline (`actual_frame_timeline_slice`) — ts/dur en
    CLOCK_BOOTTIME (dominio de la traza).
El `clock_snapshot` del propio trace da el offset BOOTTIME−MONOTONIC
que convierte `at` — nada se asume a mano.

Entrada: <traza.perfetto> <metrics.json> [salida.txt]
  metrics.json = dump `[metrics-host]` reensamblado (chunks k/n ya unidos).
Salida: applyEnd→frame-completado (app) y applyEnd→presentado (SF), con
todas las muestras. El upid de la app se detecta por dominancia de
`Buffer Stuffing` (ticker feedstress) o, en su defecto, el upid con más
frames en la ventana del ring.

Requiere: `pip install perfetto` (trace_processor se descarga solo).
Si el módulo no está en el python del PATH se busca el venv convencional
`$TP_VENV` o `~/.cache/tp-venv`.
"""
import bisect
import glob
import json
import os
import sys

try:
    from perfetto.trace_processor import TraceProcessor
except ModuleNotFoundError:
    for base in (os.environ.get("TP_VENV"), os.path.expanduser("~/.cache/tp-venv")):
        if base:
            sys.path.extend(glob.glob(os.path.join(base, "lib/python*/site-packages")))
    from perfetto.trace_processor import TraceProcessor


def pct(lat, q):
    if not lat:
        return 0.0
    return lat[min(int(len(lat) * q), len(lat) - 1)]


def main() -> int:
    trace_path, metrics_path = sys.argv[1], sys.argv[2]
    out_path = sys.argv[3] if len(sys.argv) > 3 else None

    tp = TraceProcessor(trace=trace_path)

    snap = list(tp.query(
        "SELECT clock_name, clock_value FROM clock_snapshot LIMIT 16"))
    boot = next(r.clock_value for r in snap if r.clock_name == "BOOTTIME")
    mono = next(r.clock_value for r in snap if r.clock_name == "MONOTONIC")
    offset = boot - mono  # ns

    recs = json.load(open(metrics_path))["recentCommits"]
    commits = [(r["f"], r["at"] * 1_000_000 + offset) for r in recs]
    lo, hi = commits[0][1], commits[-1][1]

    # upid de la app: dominante en Buffer Stuffing; fallback = más frames
    # dentro de la ventana del ring.
    cand = list(tp.query(
        "SELECT upid, jank_type, COUNT(*) c FROM actual_frame_timeline_slice"
        " WHERE ts > %d AND ts < %d GROUP BY upid, jank_type"
        " ORDER BY upid, c DESC" % (lo, hi)))
    app_upid = None
    for r in cand:
        if r.jank_type and "Stuffing" in r.jank_type:
            app_upid = r.upid
            break
    if app_upid is None:
        per = {}
        for r in cand:
            per[r.upid] = per.get(r.upid, 0) + r.c
        app_upid = max(per, key=per.get)

    lines = []
    for name, upid in (("app_frame_end", app_upid), ("sf_presented", None)):
        if upid is None:
            # SurfaceFlinger: frames cuyo upid difiere del de la app.
            rows = tp.query(
                "SELECT ts, dur FROM actual_frame_timeline_slice"
                " WHERE upid != %d" % app_upid)
        else:
            rows = tp.query(
                "SELECT ts, dur FROM actual_frame_timeline_slice"
                " WHERE upid = %d" % upid)
        ends = sorted(f.ts + f.dur for f in rows)
        lat = sorted(
            (ends[i] - a) / 1e6
            for _, a in commits
            if (i := bisect.bisect_right(ends, a)) < len(ends))
        if not lat:
            lines.append("%s: sin muestras (ring no solapa la traza)" % name)
            continue
        lines.append(
            "%s n=%d p50=%.1f p95=%.1f max=%.1f min=%.1f ms"
            % (name, len(lat), pct(lat, .5), pct(lat, .95), lat[-1], lat[0]))
        lines.append("  samples_ms=" + ",".join("%.2f" % x for x in lat))

    header = ("commit→present — %s\n"
              "offset BOOTTIME−MONOTONIC=%d ns | app upid=%s\n"
              % (trace_path, offset, app_upid))
    report = header + "\n".join(lines) + "\n"
    if out_path:
        with open(out_path, "w") as f:
            f.write(report)
    sys.stdout.write(report)
    tp.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
