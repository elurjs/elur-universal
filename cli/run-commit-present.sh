#!/usr/bin/env bash
# cli/run-commit-present.sh — corrida reproducible commit→present (R7.7)
# sobre artefacto release instalado.
#
# Protocolo (condiciones fijas entre réplicas):
#   · APK release ya instalado; cold start por force-stop
#   · perfetto solo frametimeline+inputevent (sin ftrace — liviano)
#   · duración 20s: settle 3s → swipes → taps → KEYCODE_HOME a ~14s
#     DENTRO de la ventana: el ring de ElurMetrics (128 commits ≈1.5s)
#     debe solapar la traza — el dump tras HOME es el tramo final.
#   · dump `[metrics-host]` viene chunked "k/n" (límite ~4KB del logger)
#     — el script lo reensambla antes de correlacionar.
#
# Evidencia por corrida (OUT/rep-N/):
#   · metrics.json — dump reensamblado
#   · trace.perfetto.gz — traza comprimida
#   · report.txt — offset de reloj + latencias + muestras
#
# Uso: cli/run-commit-present.sh [réplicas=1] [outdir]
# Requiere: adb + device, perfetto en el device, python3 + `pip install
# perfetto` en el host (trace_processor).
set -u
PKG=${PKG:-com.elur.universal}
ACT=$PKG/com.elur.universal.MainActivity
REPS=${1:-1}
OUT=${2:-docs/benchmarks/raw/$(date +%F)-commit-present}
CFG=/data/local/tmp/commit-present.pbtxt
TRACE=/data/misc/perfetto-traces/commit-present.perfetto

mkdir -p "$OUT"
adb shell getprop ro.product.model > "$OUT/device.txt"
adb shell getprop ro.build.version.release >> "$OUT/device.txt"

# Config mínima: FrameTimeline + input. Perfetto no lee /data/local/tmp
# directo (SELinux) — siempre por stdin (-c -).
adb shell 'cat > '$CFG' <<EOF
buffers { size_kb: 65536 fill_policy: RING_BUFFER }
data_sources { config { name: "android.surfaceflinger.frametimeline" } }
data_sources { config { name: "android.input.inputevent" } }
duration_ms: 20000
EOF'

run_replica() {
    local rep=$1 dir=$OUT/rep-$rep
    mkdir -p "$dir"
    adb logcat -c
    adb shell am force-stop $PKG
    adb shell am start -n $ACT --ez trace true >/dev/null
    sleep 5                                        # cold start + settle
    adb shell 'cat '$CFG' | perfetto --txt --background -c - -o '$TRACE &
    sleep 3                                        # perfetto armado
    adb shell input swipe 540 2000 540 600 400
    adb shell input swipe 540 2000 540 600 400
    sleep 5
    adb shell input tap 540 1200; sleep 0.8
    adb shell input tap 540 1200; sleep 0.8
    adb shell input tap 540 1200
    adb shell input keyevent KEYCODE_HOME          # dump dentro de la traza

    # Espera a que perfetto cierre la traza (pull temprano = archivo
    # vacío). Cap de seguridad si el daemon quedó zombie.
    local waited=0
    while adb shell pidof perfetto 2>/dev/null | grep -q .; do
        sleep 1; waited=$((waited+1))
        [ "$waited" -gt 30 ] && { echo "!! rep-$rep: perfetto no cerró"; break; }
    done

    # Dump chunked → metrics.json reensamblado
    adb logcat -d | grep -oE '\[metrics-host\] [0-9]+/[0-9]+ .*' | sort -V \
        | sed -E 's/^\[metrics-host\] [0-9]+\/[0-9]+ //' | tr -d '\n' \
        > "$dir/metrics.json"
    # Taps para la cadena input→commit→present: `touch down t=` va en
    # uptimeMillis (MONOTONIC) — mismo dominio que recentCommits[].at.
    adb logcat -d | grep -E '\[trace\] touch down|\[trace\] click' \
        > "$dir/taps.log" || true
    grep -c '{' "$dir/metrics.json" >/dev/null || {
        echo "!! rep-$rep: dump ausente/truncado — descartada"; return 1; }

    adb pull "$TRACE" "$dir/trace.perfetto" >/dev/null
    adb shell rm -f "$TRACE"
    python3 "$(dirname "$0")/commit-present.py" \
        "$dir/trace.perfetto" "$dir/metrics.json" "$dir/report.txt" \
        "$dir/taps.log"
    gzip -f "$dir/trace.perfetto"
    echo "== rep-$rep: $(grep -E 'app_frame_end|sf_presented' "$dir/report.txt" | tr '\n' ' ')"
}

for rep in $(seq 1 "$REPS"); do
    run_replica "$rep" || run_replica "$rep"       # un reintento por réplica
done
echo "== réplicas en $OUT"
