// Probe §5.6 (ADR-0123): el MISMO draw-list ADR-0020 en dos superficies —
// views (android.graphics.Canvas) vs Skia raster (renderPolicy:"custom").
// La verificación es visual: ambas cajas deben verse idénticas.
import { ui, type UIResult } from "../../src/ir/ui";
import type { CanvasCmd } from "../../src/ir/schema";

const draw: CanvasCmd[] = [
    { op: "clear", color: "#eef" },
    { op: "rect", x: 8, y: 8, w: 60, h: 40, fill: "#e41" },
    { op: "rect", x: 78, y: 8, w: 60, h: 40, radius: 8, stroke: "#36f", lineWidth: 3 },
    { op: "circle", x: 38, y: 78, r: 22, fill: "#4a4" },
    { op: "circle", x: 108, y: 78, r: 22, stroke: "#f80", lineWidth: 4 },
    { op: "line", x1: 8, y1: 120, x2: 138, y2: 120, stroke: "#333", lineWidth: 2 },
    { op: "path", d: "M8 140 L40 110 L72 140 Z", fill: "#a3c" },
    { op: "text", text: "skia", x: 90, y: 145, size: 18, color: "#123" },
    { op: "save" },
    { op: "translate", x: 110, y: 150 },
    { op: "rotate", deg: 30 },
    { op: "rect", x: -10, y: -10, w: 20, h: 20, fill: "#3ac" },
    { op: "restore" },
];

export function createApp(): UIResult {
    return ui`
        <column id="root" style=${{ padding: 16 }}>
            <row style=${{ gap: 16 }}>
                <canvas id="cvViews" draw=${draw}
                        style=${{ width: 160, height: 170 }} />
                <canvas id="cvSkia" draw=${draw} renderPolicy=${"custom"}
                        style=${{ width: 160, height: 170 }} />
            </row>
        </column>
    `;
}
