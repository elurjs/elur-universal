#!/usr/bin/env bash
# cli/bench-compare-android.sh — Head-to-head Android physical benchmark runner
# for PulseFeed 1000 across Elur Universal, React Native, and Flutter
# (Debug & Release, identical device, identical aggressive gestures, zero-bias metrics).
#
# Measures BOTH TTID (Displayed / am start -W) AND true TTFD (ActivityTaskManager
# "Fully drawn"), aggressive high-velocity scroll (100ms flings) with mid-fling
# visual blanking detection (3 mid-scroll screenshots + pixel gap analysis),
# HWUI gfxinfo (Elur & RN) + Impeller FrameTiming (Flutter), live mutations,
# native widget verification (RecyclerView check + JS fallback warning check),
# and idle/post-load PSS + Native Heap memory.
set -euo pipefail

LABEL=""
PKG=""
ACT=""
APK=""
EXTRA=""
RUNS=5
OUT="docs/benchmarks/raw/$(date +%F)-compare-v2"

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

parse_android_dur_ms() {
    # Parses Android ActivityTaskManager duration strings like "+363ms" or "+1s452ms" → ms
    python3 -c '
import re, sys
s = sys.stdin.read()
m = re.search(r"\+(?:(\d+)s)?(\d+)ms", s)
if not m:
    print(0)
else:
    sec = int(m.group(1) or 0)
    ms = int(m.group(2) or 0)
    print(sec * 1000 + ms)
'
}

echo "=== [$LABEL] Cold starts — TTID (Displayed) + TTFD (Fully drawn) (N=$RUNS) ==="
echo "rep,ttid_ms,ttfd_ms,wait_ms" > "$DIR/cold.csv"
for r in $(seq 1 "$RUNS"); do
    adb shell am force-stop "$PKG"
    sleep 1.4
    adb logcat -c
    # shellcheck disable=SC2086
    OUT_AM=$(adb shell am start -W -n "$ACT" $EXTRA 2>&1 | tr -d '\r')
    TOT=$(echo "$OUT_AM" | awk '/TotalTime:/{print $2}')
    WAIT=$(echo "$OUT_AM" | awk '/WaitTime:/{print $2}')
    # Wait up to 4.5s for official ActivityTaskManager "Fully drawn" (real content TTFD)
    TTFD=0
    for _ in $(seq 1 30); do
        FD_LINE=$(adb logcat -d -s ActivityTaskManager | grep "Fully drawn $PKG" | tail -n 1 || true)
        if [[ -n "$FD_LINE" ]]; then
            TTFD=$(echo "$FD_LINE" | parse_android_dur_ms)
            break
        fi
        sleep 0.15
    done
    # Capture boot log on run #1 for engine/fallback/rect0 diagnostics
    if [[ "$r" == "1" ]]; then
        adb logcat -d > "$DIR/boot-logcat.txt" 2>/dev/null || true
    fi
    echo "$r,${TOT:-0},${TTFD:-0},${WAIT:-0}" >> "$DIR/cold.csv"
    echo "  [$LABEL] cold #$r: TTID=${TOT:-?}ms  TTFD(FullyDrawn)=${TTFD:-?}ms"
    sleep 1.2
done

echo "=== [$LABEL] Warm starts (N=$RUNS) ==="
echo "rep,total_ms" > "$DIR/warm.csv"
for r in $(seq 1 "$RUNS"); do
    adb shell input keyevent KEYCODE_HOME
    sleep 1.3
    # shellcheck disable=SC2086
    OUT_AM=$(adb shell am start -W -n "$ACT" $EXTRA 2>&1 | tr -d '\r')
    TOT=$(echo "$OUT_AM" | awk '/TotalTime:/{print $2}')
    if [[ -z "$TOT" ]]; then
        TOT=$(echo "$OUT_AM" | awk '/WaitTime:/{print $2}')
    fi
    echo "$r,${TOT:-0}" >> "$DIR/warm.csv"
    echo "  [$LABEL] warm #$r: TotalTime=${TOT:-?}ms"
    sleep 0.8
done

echo "=== [$LABEL] Fresh boot -> Idle mem -> UI dump -> 12 AGGRESSIVE flings (100ms) + mid-fling blanking captures -> mutations -> post mem ==="
adb shell am force-stop "$PKG"
sleep 1.4
adb logcat -c
# shellcheck disable=SC2086
adb shell am start -W -n "$ACT" $EXTRA > /dev/null
sleep 3.5

adb shell dumpsys meminfo "$PKG" > "$DIR/mem-idle.txt"
adb shell uiautomator dump /sdcard/bench_ui.xml > /dev/null 2>&1 || true
adb shell cat /sdcard/bench_ui.xml > "$DIR/ui-dump.xml" 2>/dev/null || true
adb exec-out screencap -p > "$DIR/screen-idle.png" || true

# Scroll lane: 12 AGGRESSIVE high-velocity flings (100ms duration = real fast flick!)
# plus 3 mid-fling screenshots captured while scrolling at peak velocity to detect blanking!
adb logcat -c
adb shell dumpsys gfxinfo "$PKG" reset > /dev/null || true
CAP_IDX=0
for i in $(seq 1 12); do
    adb shell input swipe 540 1950 540 420 100
    if [[ "$i" == "4" || "$i" == "8" || "$i" == "12" ]]; then
        CAP_IDX=$((CAP_IDX + 1))
        sleep 0.10
        adb exec-out screencap -p > "$DIR/mid-scroll-${CAP_IDX}.png" || true
        sleep 0.18
    else
        sleep 0.25
    fi
done
sleep 1.2
adb shell dumpsys gfxinfo "$PKG" > "$DIR/gfx-scroll.txt"
adb shell dumpsys gfxinfo "$PKG" framestats > "$DIR/framestats-scroll.txt"
adb logcat -d -s flutter | grep '\[FLUTTER_TIMINGS\]' > "$DIR/flutter-scroll.txt" || true

# Mutation lane: locate Invertir / Alta / Todos from UI dump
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

adb logcat -c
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
sleep 1.1
adb shell dumpsys gfxinfo "$PKG" > "$DIR/gfx-mutate.txt"
adb logcat -d -s flutter | grep '\[FLUTTER_TIMINGS\]' > "$DIR/flutter-mutate.txt" || true
adb shell dumpsys meminfo "$PKG" > "$DIR/mem-post.txt"
adb exec-out screencap -p > "$DIR/screen.png" || true

python3 - "$DIR" "$LABEL" "$PKG" "$APK" <<'PYEOF'
import csv, json, os, re, struct, sys, zipfile, zlib

d, label, pkg, apk = sys.argv[1:5]

def stats(vals):
    vals = sorted(v for v in vals if v > 0)
    if not vals:
        return None
    n = len(vals)
    pct = lambda p: round(vals[min(n - 1, max(0, int((p / 100.0) * n + 0.999999) - 1))], 2)
    return {"n": n, "min": round(vals[0], 2), "p50": pct(50), "p95": pct(95), "max": round(vals[-1], 2), "mean": round(sum(vals) / n, 2)}

cold_rows = list(csv.DictReader(open(os.path.join(d, "cold.csv"))))
cold_ttid = [float(r["ttid_ms"]) for r in cold_rows]
cold_ttfd = [float(r["ttfd_ms"]) for r in cold_rows]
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

def parse_flutter_timings(path):
    if not os.path.exists(path):
        return None
    lines = [l.strip() for l in open(path, errors="replace") if "[FLUTTER_TIMINGS]" in l]
    if not lines:
        return None
    bursts = []
    for l in lines:
        m = {k: v for k, v in re.findall(r"(\w+)=([\d.]+)", l)}
        if not m:
            continue
        bursts.append({
            "totalFrames": int(m.get("count", 0)),
            "jankyFrames": int(m.get("jank", 0)),
            "jankPct": float(m.get("jankPct", 0.0)),
            "p50Ms": float(m.get("p50", 0.0)),
            "p90Ms": float(m.get("p90", 0.0)),
            "p95Ms": float(m.get("p95", 0.0)),
            "p99Ms": float(m.get("p99", 0.0)),
            "buildP50Ms": float(m.get("buildP50", 0.0)),
            "rasterP50Ms": float(m.get("rasterP50", 0.0)),
        })
    if not bursts:
        return None
    total_frames = sum(b["totalFrames"] for b in bursts)
    janky_frames = sum(b["jankyFrames"] for b in bursts)
    return {
        "totalFrames": total_frames,
        "jankyFrames": janky_frames,
        "jankPct": round(janky_frames * 100.0 / max(1, total_frames), 2),
        "p50MsRange": [min(b["p50Ms"] for b in bursts), max(b["p50Ms"] for b in bursts)],
        "p90MsRange": [min(b["p90Ms"] for b in bursts), max(b["p90Ms"] for b in bursts)],
        "p95MsRange": [min(b["p95Ms"] for b in bursts), max(b["p95Ms"] for b in bursts)],
        "p99MsRange": [min(b["p99Ms"] for b in bursts), max(b["p99Ms"] for b in bursts)],
        "buildP50MsRange": [min(b["buildP50Ms"] for b in bursts), max(b["buildP50Ms"] for b in bursts)],
        "rasterP50MsRange": [min(b["rasterP50Ms"] for b in bursts), max(b["rasterP50Ms"] for b in bursts)],
        "burstCount": len(bursts),
        "bursts": bursts,
    }

def analyze_png_blanking(path):
    """Pure-stdlib PNG analyzer for list viewport (y=520..2150): detects large
    contiguous vertical blanking regions where cards disappeared (solid #F1F5F9
    background or pure white with zero dark text/colored avatar pixels)."""
    if not os.path.exists(path) or os.path.getsize(path) < 1000:
        return None
    data = open(path, "rb").read()
    if data[:8] != b"\x89PNG\r\n\x1a\n":
        return None
    pos = 8
    w = h = bpp = 0
    idat = bytearray()
    while pos < len(data):
        ln = struct.unpack(">I", data[pos:pos+4])[0]
        ctype = data[pos+4:pos+8]
        chunk = data[pos+8:pos+8+ln]
        pos += 12 + ln
        if ctype == b"IHDR":
            w, h, bd, ct = struct.unpack(">IIBB", chunk[:10])
            bpp = 4 if ct == 6 else 3
        elif ctype == b"IDAT":
            idat.extend(chunk)
        elif ctype == b"IEND":
            break
    raw = zlib.decompress(bytes(idat))
    stride = w * bpp
    # Reconstruct scanlines (fast paeth/sub/up/avg)
    y_start = min(h - 1, 520)
    y_end = min(h, 2150)
    prev = bytearray(stride)
    blank_rows = 0
    max_blank_band = 0
    cur_blank_band = 0
    colored_rows = 0
    total_rows = 0
    idx = 0
    for y in range(y_end):
        ftype = raw[idx]; idx += 1
        row = bytearray(raw[idx:idx+stride]); idx += stride
        if ftype == 1:
            for i in range(bpp, stride):
                row[i] = (row[i] + row[i - bpp]) & 0xFF
        elif ftype == 2:
            for i in range(stride):
                row[i] = (row[i] + prev[i]) & 0xFF
        elif ftype == 3:
            for i in range(stride):
                a = row[i - bpp] if i >= bpp else 0
                row[i] = (row[i] + ((a + prev[i]) >> 1)) & 0xFF
        elif ftype == 4:
            for i in range(stride):
                a = row[i - bpp] if i >= bpp else 0
                b = prev[i]
                c = prev[i - bpp] if i >= bpp else 0
                p = a + b - c
                pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                pr = a if (pa <= pb and pa <= pc) else (b if pb <= pc else c)
                row[i] = (row[i] + pr) & 0xFF
        prev = row
        if y < y_start:
            continue
        total_rows += 1
        # Sample 120 pixels across x=60..1020: count non-blank (dark text / colored avatar / badge)
        # Card background is #FFFFFF (255,255,255), list bg is #F1F5F9 (241,245,249).
        # Any pixel with min(r,g,b) < 210 indicates real rendered content (text, avatar, badge).
        content_px = 0
        for x in range(60, min(w, 1020), 8):
            off = x * bpp
            r, g, b = row[off], row[off+1], row[off+2]
            if min(r, g, b) < 210:
                content_px += 1
        if content_px >= 3:
            colored_rows += 1
            cur_blank_band = 0
        else:
            blank_rows += 1
            cur_blank_band += 1
            if cur_blank_band > max_blank_band:
                max_blank_band = cur_blank_band
    # Normal gap between 84dp cards (~258px row pitch, ~120px content band + ~138px padding/white)
    # Any contiguous blank band > 320px (>1.25 full card heights with ZERO text/avatars!) = missing card!
    return {
        "maxBlankBandPx": max_blank_band,
        "contentRowPct": round(colored_rows * 100.0 / max(1, total_rows), 1),
        "blankingDetected": max_blank_band > 320,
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
boot_log = open(os.path.join(d, "boot-logcat.txt"), errors="replace").read() if os.path.exists(os.path.join(d, "boot-logcat.txt")) else ""

mid_scroll = [analyze_png_blanking(os.path.join(d, f"mid-scroll-{i}.png")) for i in (1, 2, 3)]
idle_blank = analyze_png_blanking(os.path.join(d, "screen-idle.png"))

res = {
    "label": label,
    "package": pkg,
    "apkMB": apk_mb,
    "arm64LibsMB": so_libs,
    "verifiedUiInit": ("PulseFeed 1000" in ui_init) or ("Pedido #0001" in ui_init),
    "verifiedFilterAlta334": ("334" in ui_alta),
    "hasRecyclerView": ("RecyclerView" in ui_init),
    "jsFallbackWarnings": len(re.findall(r"fallback al path JS", boot_log)),
    "rectZeroWarnings": len(re.findall(r"hoja \d+ en rect 0", boot_log)),
    "coldTtidMs": stats(cold_ttid),
    "coldTtfdMs": stats(cold_ttfd),
    "warmStartMs": stats(warm),
    "scrollGfx": parse_gfx(os.path.join(d, "gfx-scroll.txt")),
    "flutterScroll": parse_flutter_timings(os.path.join(d, "flutter-scroll.txt")),
    "mutateGfx": parse_gfx(os.path.join(d, "gfx-mutate.txt")),
    "flutterMutate": parse_flutter_timings(os.path.join(d, "flutter-mutate.txt")),
    "idleBlankCheck": idle_blank,
    "midScrollBlankChecks": mid_scroll,
    "anyScrollBlanking": any(x and x["blankingDetected"] for x in mid_scroll),
    "memIdle": mem_idle,
    "memPost": mem_post,
    "deltaPssMB": delta_pss,
}

with open(os.path.join(d, "result.json"), "w") as f:
    json.dump(res, f, indent=2)
print(json.dumps(res, indent=2))
PYEOF
