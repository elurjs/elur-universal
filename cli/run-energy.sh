#!/bin/bash
# R7.7 — medición de energía sin USB (adb por WiFi, device unplugged).
# Uso: DEVICE=<serial-wifi> ./cli/run-energy.sh [segundos]
# Workload fijo: feedstress (pump activo) + swipe sostenido.
set -euo pipefail
DEV="${DEVICE:-192.168.1.57:5555}"
PKG=com.elur.universal.dev
DUR="${1:-60}"
OUT="docs/benchmarks/raw/$(date +%F)-energy-$(date +%H%M)"
mkdir -p "$OUT"

snap() { # $1=nombre
    adb -s "$DEV" shell dumpsys battery > "$OUT/battery-$1.txt"
    adb -s "$DEV" shell dumpsys batterystats "$PKG" > "$OUT/bstats-$1.txt"
    adb -s "$DEV" shell cat /proc/net/xt_qtaguid/stats 2>/dev/null \
        | grep " $(adb -s "$DEV" shell stat -c %u /proc/$(adb -s "$DEV" shell pidof $PKG) 2>/dev/null) " \
        > "$OUT/net-$1.txt" || true
}

charge_uah() { grep "Charge counter" "$OUT/battery-$1.txt" | awk '{print $3}'; }

adb -s "$DEV" shell am force-stop "$PKG"
sleep 1
snap pre
adb -s "$DEV" shell am start -n "$PKG"/com.elur.universal.MainActivity
sleep 3

END=$((SECONDS + DUR))
while [ $SECONDS -lt $END ]; do
    # swipe sostenido: fling largo + settle, ~1/s
    adb -s "$DEV" shell input swipe 540 1900 540 500 280
    sleep 1
done
snap post
adb -s "$DEV" shell dumpsys gfxinfo "$PKG" framestats > "$OUT/gfxinfo.txt" || true

PRE=$(charge_uah pre); POST=$(charge_uah post)
{
    echo "device: $DEV  pkg: $PKG  duración: ${DUR}s  $(date -Is)"
    echo "charge counter pre=${PRE}µAh post=${POST}µAh delta=$((POST-PRE))µAh"
    echo "(delta<0 = consumo — el contador decrece al descargar)"
    echo "--- cpu/wakelock uid ---"
    grep -iE "cpu|wake" "$OUT/bstats-post.txt" | head -8
} | tee "$OUT/report.txt"
