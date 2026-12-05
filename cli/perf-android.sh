#!/usr/bin/env bash
# cli/perf-android.sh — Suite oficial on-device Android (P5, P6, P7, P8).
# Documentación: docs/PERFORMANCE-SUITE.md.
#
# Mide sobre un dispositivo Android físico conectado por adb:
#   P5 — Cold start (N réplicas alternadas QuickJS-ng ↔ Hermes V1) + Warm start
#   P6 — Frame pacing & jank (dumpsys gfxinfo framestats sobre 10 swipes)
#   P7 — Memoria on-device (dumpsys meminfo idle vs post-scroll + ΔPSS)
#   P8 — Tamaño del APK y librerías nativas (.so)
#
# Uso: bash cli/perf-android.sh [--out dir] [--pkg com.elur.universal.dev] [--runs 5]
set -euo pipefail

OUT="docs/benchmarks/raw/$(date +%F)-perf-v0.4.2"
PKG="com.elur.universal.dev"
RUNS=5
APK="targets/android/app/build/outputs/apk/debug/app-debug.apk"

while [[ $# -gt 0 ]]; do
    case "$1" in
        --out) OUT="$2"; shift 2 ;;
        --pkg) PKG="$2"; shift 2 ;;
        --runs) RUNS="$2"; shift 2 ;;
        --apk) APK="$2"; shift 2 ;;
        *) shift ;;
    esac
done

mkdir -p "$OUT/android-raw"
ACT="$PKG/com.elur.universal.MainActivity"

echo "[perf-android] Dispositivo conectado:"
adb devices -l

MODEL=$(adb shell getprop ro.product.model | tr -d '\r')
MFR=$(adb shell getprop ro.product.manufacturer | tr -d '\r')
SOC=$(adb shell getprop ro.board.platform | tr -d '\r')
REL=$(adb shell getprop ro.build.version.release | tr -d '\r')
SDK=$(adb shell getprop ro.build.version.sdk | tr -d '\r')
SIZE=$(adb shell wm size | tr -d '\r' | tail -1)
DENS=$(adb shell wm density | tr -d '\r' | tail -1)
MEMKB=$(adb shell "awk '/MemTotal/{print \$2}' /proc/meminfo" | tr -d '\r')
BATT=$(adb shell "dumpsys battery | grep -E 'level|status|temperature'" | tr -d '\r' | tr '\n' '; ')

# Despertar pantalla y desbloquear si está en keyguard
adb shell input keyevent KEYCODE_WAKEUP || true
adb shell wm dismiss-keyguard || true
sleep 1

cold_run() {
    local engine="$1" asset="$2" rep="$3"
    adb shell am force-stop "$PKG"
    sleep 1.5
    adb logcat -c
    local start_out
    start_out=$(adb shell am start -W -n "$ACT" --es engine "$engine" --es appAsset "$asset" --ez benchmark true 2>&1 | tr -d '\r')
    local total_ms wait_ms
    total_ms=$(echo "$start_out" | awk '/TotalTime:/{print $2}')
    wait_ms=$(echo "$start_out" | awk '/WaitTime:/{print $2}')
    # Esperar engine ready en logcat (máx 10s)
    local ready_ms=""
    for _ in $(seq 1 40); do
        if adb logcat -d | grep -q "engine ready"; then
            ready_ms=$(adb logcat -d | grep -E "engine ready" | tail -1 | grep -oE '[0-9]+(\.[0-9]+)?\s*ms' | head -1 | tr -dc '0-9.' || true)
            break
        fi
        sleep 0.25
    done
    echo "$engine,$rep,${total_ms:-0},${wait_ms:-0},${ready_ms:-}" >> "$OUT/android-raw/cold_starts.csv"
    echo "[perf-android] cold $engine #$rep: TotalTime=${total_ms:-?}ms WaitTime=${wait_ms:-?}ms"
}

warm_run() {
    local engine="$1" asset="$2" rep="$3"
    adb shell input keyevent KEYCODE_HOME
    sleep 1.2
    local start_out
    start_out=$(adb shell am start -W -n "$ACT" --es engine "$engine" --es appAsset "$asset" --ez benchmark true 2>&1 | tr -d '\r')
    local total_ms
    total_ms=$(echo "$start_out" | awk '/TotalTime:/{print $2}')
    echo "$engine,$rep,${total_ms:-0}" >> "$OUT/android-raw/warm_starts.csv"
    echo "[perf-android] warm $engine #$rep: TotalTime=${total_ms:-?}ms"
}

echo "engine,rep,total_ms,wait_ms,ready_ms" > "$OUT/android-raw/cold_starts.csv"
echo "engine,rep,total_ms" > "$OUT/android-raw/warm_starts.csv"

# Detectar si existe elurApp.hbc en el APK para carril Hermes V1
HAS_HBC=0
if [[ -f "$APK" ]] && unzip -l "$APK" 2>/dev/null | grep -q "assets/elurApp.hbc"; then
    HAS_HBC=1
fi

echo "[perf-android] P5: Cold starts alternados (N=$RUNS, HAS_HBC=$HAS_HBC)..."
for rep in $(seq 1 "$RUNS"); do
    cold_run "quickjs" "elurApp.js" "$rep"
    if [[ "$HAS_HBC" -eq 1 ]]; then
        cold_run "hermes" "elurApp.js" "$rep"
    fi
done

echo "[perf-android] P5: Warm starts (N=$RUNS, quickjs)..."
adb shell am force-stop "$PKG"
sleep 1.5
adb shell am start -W -n "$ACT" --es engine quickjs --es appAsset elurApp.js --ez benchmark true > /dev/null
sleep 2
for rep in $(seq 1 "$RUNS"); do
    warm_run "quickjs" "elurApp.js" "$rep"
done

# P6 + P7: Scroll sostenido + Frame Pacing + Memoria (Idle vs Post-Scroll)
run_scroll_mem_lane() {
    local engine="$1" asset="$2"
    echo "[perf-android] P6+P7 ($engine): boot, mem idle, 10 swipes, gfxinfo + mem post..."
    adb shell am force-stop "$PKG"
    sleep 1.5
    adb logcat -c
    adb shell am start -W -n "$ACT" --es engine "$engine" --es appAsset "$asset" --ez benchmark true > /dev/null
    sleep 3
    adb shell dumpsys meminfo "$PKG" > "$OUT/android-raw/mem-$engine-idle.txt"
    adb shell dumpsys gfxinfo "$PKG" reset > /dev/null || true
    for i in $(seq 1 10); do
        adb shell input swipe 540 1850 540 550 250
        sleep 0.45
    done
    sleep 1.5
    adb shell dumpsys gfxinfo "$PKG" > "$OUT/android-raw/gfx-$engine.txt"
    adb shell dumpsys gfxinfo "$PKG" framestats > "$OUT/android-raw/framestats-$engine.txt"
    adb shell dumpsys meminfo "$PKG" > "$OUT/android-raw/mem-$engine-post.txt"
    adb logcat -d > "$OUT/android-raw/logcat-$engine.txt"
}

run_scroll_mem_lane "quickjs" "elurApp.js"
if [[ "$HAS_HBC" -eq 1 ]]; then
    run_scroll_mem_lane "hermes" "elurApp.js"
fi

# Agregar todo a JSON estructurado con Python
python3 - "$OUT" "$PKG" "$APK" "$MODEL" "$MFR" "$SOC" "$REL" "$SDK" "$SIZE" "$DENS" "$MEMKB" "$BATT" "$HAS_HBC" <<'PYEOF'
import csv, json, os, re, sys, zipfile

out, pkg, apk, model, mfr, soc, rel, sdk, size, dens, memkb, batt, has_hbc = sys.argv[1:14]
raw_dir = os.path.join(out, "android-raw")

def stats(vals):
    vals = sorted(v for v in vals if v > 0)
    if not vals:
        return None
    n = len(vals)
    pct = lambda p: round(vals[min(n - 1, max(0, int((p / 100.0) * n + 0.999999) - 1))], 3)
    return {
        "n": n,
        "min": round(vals[0], 3),
        "p50": pct(50),
        "p95": pct(95),
        "max": round(vals[-1], 3),
        "mean": round(sum(vals) / n, 3),
    }

cold = {}
with open(os.path.join(raw_dir, "cold_starts.csv")) as f:
    for r in csv.DictReader(f):
        cold.setdefault(r["engine"], []).append(float(r["total_ms"]))

warm = {}
with open(os.path.join(raw_dir, "warm_starts.csv")) as f:
    for r in csv.DictReader(f):
        warm.setdefault(r["engine"], []).append(float(r["total_ms"]))

def parse_gfx(path):
    if not os.path.exists(path):
        return None
    txt = open(path, errors="replace").read()
    def g(pat):
        m = re.search(pat, txt)
        return m.group(1) if m else None
    total = int(g(r"Total frames rendered:\s+(\d+)") or 0)
    janky = int(g(r"Janky frames:\s+(\d+)") or 0)
    jank_pct = float(g(r"Janky frames:\s+\d+\s+\(([\d.]+)%\)") or 0.0)
    p50 = float(g(r"50th percentile:\s+([\d.]+)ms") or 0.0)
    p90 = float(g(r"90th percentile:\s+([\d.]+)ms") or 0.0)
    p95 = float(g(r"95th percentile:\s+([\d.]+)ms") or 0.0)
    p99 = float(g(r"99th percentile:\s+([\d.]+)ms") or 0.0)
    return {
        "totalFrames": total,
        "jankyFrames": janky,
        "jankPct": jank_pct,
        "p50Ms": p50,
        "p90Ms": p90,
        "p95Ms": p95,
        "p99Ms": p99,
    }

def parse_mem(path):
    if not os.path.exists(path):
        return None
    txt = open(path, errors="replace").read()
    def kb(pat):
        m = re.search(pat, txt)
        return round(int(m.group(1)) / 1024.0, 2) if m else None
    return {
        "totalPssMB": kb(r"TOTAL PSS:\s+(\d+)") or kb(r"TOTAL\s+(\d+)"),
        "nativeHeapMB": kb(r"Native Heap\s+(\d+)"),
        "dalvikHeapMB": kb(r"Dalvik Heap\s+(\d+)"),
        "graphicsMB": kb(r"Graphics\s+(\d+)"),
        "glMtrackMB": kb(r"GL mtrack\s+(\d+)"),
        "eglMtrackMB": kb(r"EGL mtrack\s+(\d+)"),
        "codeMB": kb(r"Code\s+(\d+)"),
    }

engines = ["quickjs"] + (["hermes"] if has_hbc == "1" else [])
p6 = {e: parse_gfx(os.path.join(raw_dir, f"gfx-{e}.txt")) for e in engines}
p7 = {}
for e in engines:
    idle = parse_mem(os.path.join(raw_dir, f"mem-{e}-idle.txt"))
    post = parse_mem(os.path.join(raw_dir, f"mem-{e}-post.txt"))
    delta = None
    if idle and post and idle["totalPssMB"] is not None and post["totalPssMB"] is not None:
        delta = round(post["totalPssMB"] - idle["totalPssMB"], 2)
    p7[e] = {"idle": idle, "postScroll": post, "deltaPssMB": delta}

p8 = {"apkKB": round(os.path.getsize(apk) / 1024.0, 1) if os.path.exists(apk) else None, "nativeLibsKB": {}}
if os.path.exists(apk):
    with zipfile.ZipFile(apk) as z:
        for info in z.infolist():
            if info.filename.startswith("lib/arm64-v8a/") and info.filename.endswith(".so"):
                p8["nativeLibsKB"][os.path.basename(info.filename)] = round(info.file_size / 1024.0, 1)

rep = {
    "device": {
        "manufacturer": mfr,
        "model": model,
        "soc": soc,
        "androidRelease": rel,
        "sdk": int(sdk) if sdk.isdigit() else sdk,
        "screen": size,
        "density": dens,
        "ramGB": round(int(memkb) / (1024.0 * 1024.0), 2) if memkb.isdigit() else None,
        "batterySnapshot": batt.strip(),
        "package": pkg,
        "note": "USB-connected (charging) — energy µAh requires unplugged WiFi run (cli/run-energy.sh)",
    },
    "P5_startup": {
        "coldMs": {k: stats(v) for k, v in cold.items()},
        "warmMs": {k: stats(v) for k, v in warm.items()},
    },
    "P6_framePacing": p6,
    "P7_memory": p7,
    "P8_apkFootprint": p8,
}

out_json = os.path.join(out, "android-perf.json")
with open(out_json, "w") as f:
    json.dump(rep, f, indent=2)
print(f"[perf-android] Listo → {out_json}")
print(json.dumps(rep, indent=2))
PYEOF
