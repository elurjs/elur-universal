// Probe de verificación §5.3 (ADR-0118): escena con dirección RTL,
// bordes lógicos, boxSizing, position:static y display:contents.
// Corre en web y Android — los [trace] layout del host permiten
// contrastar los rects emitidos con el oráculo (tests/layout/corpus/
// yoga-3-2-features.json).
import { ui, type UIResult } from "../../src/ir/ui";

export function createApp(): UIResult {
    return ui`
        <column id="root" style=${{ padding: 16, gap: 8 }}>
            <row id="rtl" style=${{
            direction: "rtl",
            paddingInlineStart: 20,
            paddingInlineEnd: 10,
            gap: 4,
            height: 24,
        }}>
                <view id="rtlA" style=${{ width: 30, height: 10, backgroundColor: "#e41" }} />
                <view id="rtlB" style=${{ width: 30, height: 10, backgroundColor: "#4a4" }} />
            </row>
            <column id="box" style=${{ height: 80 }}>
                <view id="cb" style=${{
            width: 100, height: 50, padding: 10,
            boxSizing: "content-box", backgroundColor: "#36f",
        }} />
                <view id="bb" style=${{
            width: 100, height: 20, padding: 10,
            boxSizing: "border-box", backgroundColor: "#f80",
        }} />
            </column>
            <column id="ghost" style=${{ display: "contents" }}>
                <view id="g1" style=${{ width: 30, height: 10, backgroundColor: "#a3c" }} />
                <view id="g2" style=${{ width: 20, height: 10, backgroundColor: "#3ac" }} />
            </column>
            <column id="stat" style=${{ height: 30 }}>
                <view id="s1" style=${{
            width: 30, height: 10, position: "static",
            top: 40, left: 30, backgroundColor: "#999",
        }} />
                <view id="s2" style=${{
            width: 30, height: 10, position: "relative",
            top: 5, left: 20, backgroundColor: "#222",
        }} />
            </column>
            <row id="base" style=${{ alignItems: "baseline", gap: 8, height: 30 }}>
                <text id="t1">Hola</text>
                <text id="t2" style=${{ fontSize: 24 }}>Mundo</text>
            </row>
            <row id="ratios" style=${{ gap: 8 }}>
                <view id="ar1" style=${{ width: 40, aspectRatio: 2, backgroundColor: "#2a5" }} />
                <view id="ar2" style=${{ height: 20, aspectRatio: 0.5, backgroundColor: "#c27" }} />
            </row>
        </column>
    `;
}
