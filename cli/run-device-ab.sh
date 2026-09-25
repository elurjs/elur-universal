#!/usr/bin/env bash
# cli/run-device-ab.sh — A/B on-device verificable nativeList on/off (U14).
#
# Protocolo (condiciones fijas entre réplicas):
#   · mismo APK ya instalado — el sha256 se registra una vez por corrida
#   · mismo engine (quickjs), mismo asset (elurApp.js), benchmark=true
#     (silencia [binary-perf] por batch — sin overhead de logging)
#   · estado inicial: force-stop → cold start; prefs siempre explícitas
#     vía extras (nativeList/engine/appAsset/benchmark van en cada intent)
#   · escenario: settle 4s tras `engine ready`, luego 8 swipes
#     idénticos 540,1800→540,700 (250 ms, 0.6 s entre swipes), settle 2s
#   · réplicas alternadas por carril: A,B,A,B,… (nunca 3 seguidas del
#     mismo) — la deriva térmica se reparte entre carriles
#
# Evidencia por réplica (docs/benchmarks/raw/<tag>/r<N>-<lane>/):
#   · boot.txt   — caps=… (cap declarada) + fp=… (fingerprint de sesión)
#   · lane.txt   — presencia/ausencia de "[natlist] attach" (path REAL,
#                  no el intent pedido) + conteo de [binary-perf]
#   · logcat.txt — logcat completo de la réplica
#   · gfxinfo.txt — resumen de frames (suplementario, no prueba de jank)
#   · framestats.csv — FrameTimeline por frame (vsync→completado, jank)
#   · meminfo.txt — dumpsys meminfo (heap nativo/gráfico)
#   · screen.png — HUD final (fps · vis · scrollEv · upd · items)
#
# Uso: cli/run-device-ab.sh [réplicas=3] [outdir]
set -u
PKG=com.elur.universal.dev
ACT=$PKG/com.elur.universal.MainActivity
REPS=${1:-3}
OUT=${2:-docs/benchmarks/raw/$(date +%F)-ab-nativeList}
APK=targets/android/app/build/outputs/apk/debug/app-debug.apk

mkdir -p "$OUT"
sha256sum "$APK" > "$OUT/apk.sha256"
adb shell getprop ro.product.model > "$OUT/device.txt"
adb shell getprop ro.build.version.release >> "$OUT/device.txt"
adb shell wm size >> "$OUT/device.txt"
adb shell wm density >> "$OUT/device.txt"

run_replica() {
    local rep=$1 lane=$2 nflag=$3
    local dir="$OUT/r$rep-$lane"
    mkdir -p "$dir"
    adb shell am force-stop $PKG
    sleep 2  # force-stop es async: un start inmediato puede entregar el
             # intent a la task moribunda (onNewIntent NO relanza por
             # toggles — el carril quedaría con el valor de la sesión vieja)
    adb logcat -c
    # --ez (boolean), no -e (string): getBooleanExtra con un extra de
    # tipo string devuelve el default — con -e ambos carriles serían
    # el mismo y la evidencia de caps=… lo delataría.
    adb shell am start -n $ACT --es engine quickjs \
        --es appAsset elurApp.js --ez nativeList "$nflag" --ez benchmark true \
        > /dev/null
    # Espera `engine ready` (máx 20s) — evidencia de boot + caps + fp
    local i
    for i in $(seq 1 40); do
        sleep 0.5
        if adb logcat -d | grep -q "engine ready"; then break; fi
    done
    # Verificación de carril (U14): el caps=… y [natlist] attach del
    # logcat deben corresponder al toggle pedido. Si no, la réplica no
    # mide lo que dice — se descarta y se reintenta una vez.
    local caps_nl
    caps_nl=$(adb logcat -d | grep "caps=" | tail -1 | grep -c "nativeList")
    if [ "$caps_nl" -gt 0 ] && [ "$nflag" = "false" ]; then
        echo "!! r$rep-$lane: carril pedido js pero caps=tiene nativeList — descartada"
        return 1
    fi
    sleep 4  # mount del feed + primeros reportes de viewport
    local attach
    attach=$(adb logcat -d | grep -c "\[natlist\] attach")
    if [ "$nflag" = "true" ] && { [ "$caps_nl" -eq 0 ] || [ "$attach" -eq 0 ]; }; then
        echo "!! r$rep-$lane: carril pedido native pero sin cap/attach — descartada"
        return 1
    fi
    if [ "$nflag" = "false" ] && [ "$attach" -gt 0 ]; then
        echo "!! r$rep-$lane: carril pedido js pero hubo attach nativo — descartada"
        return 1
    fi
    # Escenario fijo: 8 swipes idénticos
    for i in $(seq 1 8); do
        adb shell input swipe 540 1800 540 700 250
        sleep 0.6
    done
    sleep 2
    # Captura cruda
    adb logcat -d > "$dir/logcat.txt"
    grep -E "engine ready|caps=|fp=|manifest" "$dir/logcat.txt" > "$dir/boot.txt"
    {
        echo "natlist_attach=$(grep -c "\[natlist\] attach" "$dir/logcat.txt")"
        echo "binary_perf_lines=$(grep -c "binary-perf" "$dir/logcat.txt")"
        echo "feed_taps=$(grep -c "\[feed\]" "$dir/logcat.txt")"
    } > "$dir/lane.txt"
    adb shell dumpsys gfxinfo $PKG > "$dir/gfxinfo.txt"
    adb shell dumpsys gfxinfo $PKG framestats > "$dir/framestats.csv"
    adb shell dumpsys meminfo $PKG > "$dir/meminfo.txt"
    adb exec-out screencap -p > "$dir/screen.png"
    echo "== r$rep $lane: $(cat "$dir/lane.txt" | tr '\n' ' ')"
}

for rep in $(seq 1 "$REPS"); do
    # Reintento único por réplica: una descartada no entra al raw.
    run_replica "$rep" native true || run_replica "$rep" native true
    run_replica "$rep" js     false || run_replica "$rep" js     false
done
echo "== A/B completo → $OUT"
