// Overlay de inspección (docs §3.16) — `?__inspect=1` en la URL dibuja
// sobre la app las cajas de cada `[data-elur-id]` con su id y tipo, más
// los avisos strict recogidos en console.warn con prefijo [elur].
// Solo desarrollo: en producción la URL no lo lleva y no hay coste.

interface Warn { msg: string }

const warns: Warn[] = [];
const MAX_WARNS = 24;

export function installInspector(doc: Document): void {
    if (typeof doc.defaultView === "undefined" || !doc.defaultView) return;
    const win = doc.defaultView;

    const canvas = doc.createElement("canvas");
    canvas.style.cssText =
        "position:fixed;inset:0;pointer-events:none;z-index:2147483647";
    doc.documentElement.appendChild(canvas);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const origWarn = console.warn;
    console.warn = (...a: unknown[]) => {
        const msg = a.map(String).join(" ");
        if (msg.includes("[elur]") && warns.length < MAX_WARNS) {
            warns.push({ msg });
        }
        origWarn.apply(console, a);
    };

    const draw = () => {
        const dpr = win.devicePixelRatio || 1;
        const w = win.innerWidth, h = win.innerHeight;
        if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
            canvas.width = w * dpr;
            canvas.height = h * dpr;
            canvas.style.width = `${w}px`;
            canvas.style.height = `${h}px`;
        }
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, w, h);
        ctx.font = "10px monospace";
        ctx.textBaseline = "top";

        for (const el of doc.querySelectorAll("[data-elur-id]")) {
            const r = el.getBoundingClientRect();
            if (r.width < 1 && r.height < 1) continue;
            if (r.bottom < 0 || r.top > h || r.right < 0 || r.left > w) continue;
            ctx.strokeStyle = "rgba(255,64,160,.6)";
            ctx.lineWidth = 1;
            ctx.strokeRect(r.left + .5, r.top + .5, r.width - 1, r.height - 1);
            const id = el.getAttribute("data-elur-id");
            const t = el.getAttribute("data-elur-type") || "";
            const label = `${id}${t ? ":" + t : ""}`;
            const tw = ctx.measureText(label).width + 4;
            ctx.fillStyle = "rgba(20,20,30,.85)";
            ctx.fillRect(r.left, r.top - 12 < 0 ? r.top : r.top - 12, tw, 12);
            ctx.fillStyle = "#7ef0d4";
            ctx.fillText(label, r.left + 2, (r.top - 12 < 0 ? r.top : r.top - 12) + 1);
        }

        let y = 8;
        for (const wr of warns) {
            const tw = ctx.measureText(wr.msg).width + 8;
            ctx.fillStyle = "rgba(60,20,20,.9)";
            ctx.fillRect(8, y, Math.min(tw, w - 16), 14);
            ctx.fillStyle = "#ffd7d7";
            ctx.fillText(wr.msg, 12, y + 2, w - 24);
            y += 16;
        }
    };

    const loop = () => { draw(); win.requestAnimationFrame(loop); };
    win.requestAnimationFrame(loop);
}

/** `?__inspect=1` activa el overlay — misma convención que `__now`. */
export function inspectRequested(loc: { search: string }): boolean {
    return new URLSearchParams(loc.search).get("__inspect") === "1";
}
