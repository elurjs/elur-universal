#!/usr/bin/env bash
# cli/bench-compare-android.sh — Head-to-head Android physical benchmark runner
# for PulseFeed 1000 across Elur Universal, React Native, and Flutter
# (Debug & Release, identical device, identical gestures, identical metrics).
#
# Usage:
#   bash cli/bench-compare-android.sh --label elur-release \
#     --pkg com.bench.elurpulsefeed \
#     --act com.bench.elurpulsefeed/com.elur.universal.MainActivity \
#     --apk /path/to/app-arm64-v8a-release.apk \
#     [--extra "--es engine hermes --es appAsset elurApp.js"] \
#     [--runs 5] [--out dir]
set -euo pipefail

LABEL=""
PKG=""
ACT=""
APK=""
EXTRA=""
RUNS=5
OUT="docs/benchmarks/raw/$(date +%F)-compare-v0.4.2"

while [[ $# -gt 0 ]]; do
    case "$1" in
        --label) LABEL="$2"; shift 2 ;;
        --pkg) PKG="$2"; shift 2 ;;
        --act) ACT="$2"; shift 2 ;;
        --apk) APK="$2"; shift 2 ;;
        --extra) EXTRA="$2"; shift 2 ;;
        --runs) RUNS="$2"; shift 2 ;;
        --out) OUT="$2"; shift 2 ;;
        *) shift ;;
    esac
done

if [[ -z "$LABEL" || -z "$PKG" || -z "$ACT" ]]; then
    echo "usage: $0 --label <name> --pkg <pkg> --act <pkg/act> [--apk <path>] [--extra <str>] [--runs 5] [--out dir]" >&2
    exit 2
fi

DIR="$OUT/$LABEL"
mkdir -p "$DIR"

adb shell input keyevent KEYCODE_WAKEUP || true
adb shell wm dismiss-keyguard || true
sleep 0.5

echo "=== [$LABEL] Cold starts (N=$RUNS) ==="
echo "rep,total_ms,wait_ms" > "$DIR/cold.csv"
for r in $(seq 1 "$RUNS"); do
    adb shell am force-stop "$PKG"
    sleep 1.5
    # shellcheck disable=SC2086
    OUT_AM=$(adb shell am start -W -n "$ACT" $EXTRA 2>&1 | tr -d '\r')
    TOT=$(echo "$OUT_AM" | awk '/TotalTime:/{print $2}')
    WAIT=$(echo "$OUT_AM" | awk '/WaitTime:/{print $2}')
    echo "$r,${TOT:-0},${WAIT:-0}" >> "$DIR/cold.csv"
    echo "  [$LABEL] cold #$r: TotalTime=${TOT:-?}ms WaitTime=${WAIT:-?}ms"
    sleep 1.5
done

echo "=== [$LABEL] Warm starts (N=$RUNS) ==="
echo "rep,total_ms" > "$DIR/warm.csv"
for r in $(seq 1 "$RUNS"); do
    adb shell input keyevent KEYCODE_HOME
    sleep 1.0
    # shellcheck disable=SC2086
    OUT_AM=$(adb shell am start -W -n "$ACT" $EXTRA 2>&1 | tr -d '\r')
    TOT=$(echo "$OUT_AM" | awk '/TotalTime:/{print $2}')
    echo "$r,${TOT:-0}" >> "$DIR/warm.csv"
    echo "  [$LABEL] warm #$r: TotalTime=${TOT:-?}ms"
    sleep 0.8
done

echo "=== [$LABEL] Fresh boot -> Idle mem -> UI dump -> 12 fast swipes -> gfxinfo -> mutations -> post mem ==="
adb shell am force-stop "$PKG"
sleep 1.5
# shellcheck disable=SC2086
adb shell am start -W -n "$ACT" $EXTRA > /dev/null
sleep 3.5

adb shell dumpsys meminfo "$PKG" > "$DIR/mem-idle.txt"
adb shell uiautomator dump /sdcard/bench_ui.xml > /dev/null 2>&1 || true
adb shell cat /sdcard/bench_ui.xml > "$DIR/ui-dump.xml" 2>/dev/null || true

# Scroll lane: 12 identical rapid flings through the 1,000-item list
adb shell dumpsys gfxinfo "$PKG" reset > /dev/null || true
for i in $(seq 1 12); do
    adb shell input swipe 540 1900 540 450 220
    sleep 0.35
done
sleep 1.2
adb shell dumpsys gfxinfo "$PKG" > "$DIR/gfx-scroll.txt"
adb shell dumpsys gfxinfo "$PKG" framestats > "$DIR/framestats-scroll.txt"

# Mutation lane: locate Invertir / Alta / Todos from UI dump (fallback to header coordinates)
COORDS=$(python3 - "$DIR/ui-dump.xml" <<'PYEOF'
import re, sys, xml.etree.ElementTree as ET
path = sys.argv[1]
found = {}
try:
    root = ET.parse(path).getroot()
    for el in root.iter("node"):
        txt = (el.attrib.get("text") or el.attrib.get("content-desc") or "").strip()
        if txt in ("Todos", "Alta", "Invertir") and txt not in found:
            m = re.match(r"\[(\d+),(\d+)\]\[(\d+),(\d+)\]", el.attrib.get("bounds", ""))
            if m:
                x1, y1, x2, y2 = map(int, m.groups())
                found[txt] = f"{(x1+x2)//2} {(y1+y2)//2}"
except Exception:
    pass
for k, d in [("Invertir", "520 340"), ("Alta", "310 340"), ("Todos", "120 340")]:
    print(f"{k}={found.get(k, d)}")
PYEOF
)
echo "$COORDS" > "$DIR/btn-coords.txt"
INV_XY=$(echo "$COORDS" | awk -F= '/^Invertir=/{print $2}')
ALTA_XY=$(echo "$COORDS" | awk -F= '/^Alta=/{print $2}')
TODOS_XY=$(echo "$COORDS" | awk -F= '/^Todos=/{print $2}')

adb shell dumpsys gfxinfo "$PKG" reset > /dev/null || true
for _ in 1 2 3 4 5; do
    # shellcheck disable=SC2086
    adb shell input tap $INV_XY
    sleep 0.45
done
# shellcheck disable=SC2086
adb shell input tap $ALTA_XY
sleep 0.6
adb shell uiautomator dump /sdcard/bench_ui_alta.xml > /dev/null 2>&1 || true
adb shell cat /sdcard/bench_ui_alta.xml > "$DIR/ui-dump-alta.xml" 2>/dev/null || true
# shellcheck disable=SC2086
adb shell input tap $TODOS_XY
sleep 0.6
adb shell dumpsys gfxinfo "$PKG" > "$DIR/gfx-mutate.txt"
adb shell dumpsys meminfo "$PKG" > "$DIR/mem-post.txt"
adb exec-out screencap -p > "$DIR/screen.png" || true

python3 - "$DIR" "$LABEL" "$PKG" "$APK" <<'PYEOF'
import csv, json, os, re, sys, zipfile

d, label, pkg, apk = sys.argv[1:5]

def stats(vals):
    vals = sorted(v for v in vals if v > 0)
    if not vals:
        return None
    n = len(vals)
    pct = lambda p: round(vals[min(n - 1, max(0, int((p / 100.0) * n + 0.999999) - 1))], 2)
    return {"n": n, "min": round(vals[0], 2), "p50": pct(50), "p95": pct(95), "max": round(vals[-1], 2), "mean": round(sum(vals) / n, 2)}

cold = [float(r["total_ms"]) for r in csv.DictReader(open(os.path.join(d, "cold.csv")))]
warm = [float(r["total_ms"]) for r in csv.DictReader(open(os.path.join(d, "warm.csv")))]

def parse_gfx(path):
    txt = open(path, errors="replace").read() if os.path.exists(path) else ""
    def g(pat):
        m = re.search(pat, txt)
        return m.group(1) if m else None
    return {
        "totalFrames": int(g(r"Total frames rendered:\s+(\d+)") or 0),
        "jankyFrames": int(g(r"Janky frames:\s+(\d+)") or 0),
        "jankPct": float(g(r"Janky frames:\s+\d+\s+\(([\d.]+)%\)") or 0.0),
        "p50Ms": float(g(r"50th percentile:\s+([\d.]+)ms") or 0.0),
        "p90Ms": float(g(r"90th percentile:\s+([\d.]+)ms") or 0.0),
        "p95Ms": float(g(r"95th percentile:\s+([\d.]+)ms") or 0.0),
        "p99Ms": float(g(r"99th percentile:\s+([\d.]+)ms") or 0.0),
    }

def parse_mem(path):
    txt = open(path, errors="replace").read() if os.path.exists(path) else ""
    def kb(pat):
        m = re.search(pat, txt)
        return round(int(m.group(1)) / 1024.0, 2) if m else None
    return {
        "totalPssMB": kb(r"TOTAL PSS:\s+(\d+)") or kb(r"TOTAL\s+(\d+)"),
        "nativeHeapMB": kb(r"Native Heap\s+(\d+)"),
        "dalvikHeapMB": kb(r"Dalvik Heap\s+(\d+)"),
        "glMtrackMB": kb(r"GL mtrack\s+(\d+)"),
        "eglMtrackMB": kb(r"EGL mtrack\s+(\d+)"),
        "graphicsMB": kb(r"Graphics\s+(\d+)"),
    }

mem_idle = parse_mem(os.path.join(d, "mem-idle.txt"))
mem_post = parse_mem(os.path.join(d, "mem-post.txt"))
delta_pss = round(mem_post["totalPssMB"] - mem_idle["totalPssMB"], 2) if mem_idle["totalPssMB"] and mem_post["totalPssMB"] else None

apk_mb = round(os.path.getsize(apk) / (1024.0 * 1024.0), 2) if apk and os.path.exists(apk) else None
so_libs = {}
if apk and os.path.exists(apk):
    with zipfile.ZipFile(apk) as z:
        for info in z.infolist():
            if info.filename.startswith("lib/arm64-v8a/") and info.filename.endswith(".so"):
                so_libs[os.path.basename(info.filename)] = round(info.file_size / (1024.0 * 1024.0), 2)

ui_alta = open(os.path.join(d, "ui-dump-alta.xml"), errors="replace").read() if os.path.exists(os.path.join(d, "ui-dump-alta.xml")) else ""
ui_init = open(os.path.join(d, "ui-dump.xml"), errors="replace").read() if os.path.exists(os.path.join(d, "ui-dump.xml")) else ""

res = {
    "label": label,
    "package": pkg,
    "apkMB": apk_mb,
    "arm64LibsMB": so_libs,
    "verifiedUiInit": ("PulseFeed 1000" in ui_init) or ("Pedido #0001" in ui_init),
    "verifiedFilterAlta334": ("334" in ui_alta),
    "coldStartMs": stats(cold),
    "warmStartMs": stats(warm),
    "scrollGfx": parse_gfx(os.path.join(d, "gfx-scroll.txt")),
    "mutateGfx": parse_gfx(os.path.join(d, "gfx-mutate.txt")),
    "memIdle": mem_idle,
    "memPost": mem_post,
    "deltaPssMB": delta_pss,
}

with open(os.path.join(d, "result.json"), "w") as f:
    json.dump(res, f, indent=2)
print(json.dumps(res, indent=2))
PYEOF
