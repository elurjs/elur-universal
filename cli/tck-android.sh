#!/bin/sh
# cli/tck-android.sh <dir> <bundle.js> — carril de host Android para
# `run-tck.mjs --host` (ADR-0172): empuja el bundle + signals a
# /data/local/tmp, reinicia la app con ese appAsset y vuelca logcat a
# stdout hasta que el runner vea TCK-END y cierre el grupo.
# Requiere el APK dev instalado (dev lee /data/local/tmp — release no).
set -e
DIR="$1"; NAME="$2"
PKG="${ELUR_PKG:-com.elur.mareas.dev}"

adb push "$DIR/$NAME" "/data/local/tmp/$NAME" >/dev/null
# Signals regeneradas junto al bundle — un APK viejo no sirve de oracle
# si las signals del asset quedaron atrás (ver MainActivity dev path).
if [ -f "$DIR/elurSignals.js" ]; then
    adb push "$DIR/elurSignals.js" /data/local/tmp/elurSignals.js >/dev/null
fi
adb logcat -c
adb shell am force-stop "$PKG" >/dev/null 2>&1 || true
adb shell am start -n "$PKG/com.elur.universal.MainActivity" \
    --es appAsset "$NAME" >/dev/null
exec adb logcat -s elur-bridge:V elur-bridge-hermes:V ElurRenderer:V
