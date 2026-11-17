#!/usr/bin/env bash
# cli/run-device-ab-surface.sh — A/B on-device verificable de superficie:
# views (surface=native) vs skia-tree (surface=custom), ADR-0194.
#
# Protocolo idéntico a run-device-ab.sh (condiciones fijas entre réplicas):
#   · mismo APK ya instalado — el sha256 se registra una vez por corrida
#   · mismo engine (quickjs), mismo asset, benchmark=true
#   · estado inicial: force-stop → cold start; surface siempre explícita
#     vía extra (-es surface native|custom) en cada intent
#   · escenario: settle 4s tras `engine ready`, luego 8 swipes
#     idénticos 540,1800→540,700 (250 ms, 0.6 s entre swipes), settle 2s
#   · réplicas alternadas por carril: A,B,A,B,…
#
# Evidencia por réplica (docs/benchmarks/raw/<tag>/r<N>-<lane>/):
#   · boot.txt   — caps=… (cap declarada) + fp=… + [boot] views|skia-tree
#   · lane.txt   — presencia del sello de carril REAL ([boot] line, warns
#                  de ElurSkiaTree) — no el intent pedido
#   · logcat.txt — logcat completo de la réplica
#   · gfxinfo.txt — resumen de frames (suplementario)
#   · framestats.csv — FrameTimeline por frame (vsync→completado, jank)
#   · meminfo.txt — dumpsys meminfo (heap nativo/gráfico)
#   · screen.png — pantalla final
#
# Uso: cli/run-device-ab-surface.sh [réplicas=3] [outdir] [appAsset]
set -u
PKG=com.elur.mareas.dev
ACT=$PKG/com.elur.universal.MainActivity
REPS=${1:-3}
OUT=${2:-docs/benchmarks/raw/$(date +%F)-ab-surface}
APK=targets/android/app/build/outputs/apk/debug/app-debug.apk
ASSET=${3:-elurApp.js}

mkdir -p "$OUT"
sha256sum "$APK" > "$OUT/apk.sha256"
adb shell getprop ro.product.model > "$OUT/device.txt"
adb shell getprop ro.build.version.release >> "$OUT/device.txt"
adb shell wm size >> "$OUT/device.txt"
adb shell wm density >> "$OUT/device.txt"
adb shell getprop ro.kernel.qemu >> "$OUT/device.txt"  # emulador vs físico

run_replica() {
    local rep=$1 lane=$2 sflag=$3
    local dir="$OUT/r$rep-$lane"
    mkdir -p "$dir"
    adb shell am force-stop $PKG
    sleep 2
    adb logcat -c
    adb shell am start -n $ACT --es engine quickjs \
        --es appAsset "$ASSET" --es surface "$sflag" --ez benchmark true \
        > /dev/null
    local i
    for i in $(seq 1 40); do
        sleep 0.5
        if adb logcat -d | grep -q "engine ready"; then break; fi
    done
    # Verificación de carril: el sello [boot] views|skia-tree del logcat
    # debe corresponder al surface pedido — si no, la réplica no mide lo
    # que dice y se descarta (fallback a views con warn también cuenta
    # como views: es la evidencia honesta del carril elegido).
    local bootlane expected
    bootlane=$(adb logcat -d | grep -oE "\[boot\] (views|skia-tree)" | tail -1 | awk '{print $2}')
    expected=views; [ "$lane" = "skia" ] && expected=skia-tree
    if [ "$bootlane" != "$expected" ]; then
        echo "!! r$rep-$lane: [boot]=$bootlane ≠ carril pedido $lane — descartada"
        return 1
    fi
    sleep 4
    for i in $(seq 1 8); do
        adb shell input swipe 540 1800 540 700 250
        sleep 0.6
    done
    sleep 2
    adb logcat -d > "$dir/logcat.txt"
    grep -E "engine ready|caps=|fp=|manifest|\[boot\]" "$dir/logcat.txt" > "$dir/boot.txt"
    {
        echo "boot_lane=$bootlane"
        echo "skiatree_warns=$(grep -c "ElurSkiaTree.*no soportado" "$dir/logcat.txt")"
        echo "remeasure_warns=$(grep -c "hoja .* en rect 0" "$dir/logcat.txt")"
        echo "binary_perf_lines=$(grep -c "binary-perf" "$dir/logcat.txt")"
        echo "render_stats=$(grep "\[skiatree-render\]" "$dir/logcat.txt" | tail -1 | sed 's/.*skiatree-render\] //')"
        echo "metrics_host=$(grep "\[metrics-host\]" "$dir/logcat.txt" | tail -1 | sed 's/.*metrics-host\] //')"
    } > "$dir/lane.txt"
    adb shell dumpsys gfxinfo $PKG > "$dir/gfxinfo.txt"
    adb shell dumpsys gfxinfo $PKG framestats > "$dir/framestats.csv"
    adb shell dumpsys meminfo $PKG > "$dir/meminfo.txt"
    adb exec-out screencap -p > "$dir/screen.png"
    echo "== r$rep $lane: $(cat "$dir/lane.txt" | tr '\n' ' ')"
}

for rep in $(seq 1 "$REPS"); do
    run_replica "$rep" views native || run_replica "$rep" views native
    run_replica "$rep" skia  custom || run_replica "$rep" skia  custom
done
echo "== A/B completo → $OUT"
