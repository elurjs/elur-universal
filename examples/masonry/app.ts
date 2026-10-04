// Probe de verificación §5.8 (ADR-0122): un column con `layout:"masonry"`
// y `layoutParams` — el delegado mide cada hijo por measureChild
// (CalculateLayout standalone del subárbol) y lo asigna a la columna más
// baja. Los [trace] layout del host permiten contrastar los rects
// delegados: x por columna, y acumulada por columna.
import { ui, type UIResult } from "../../src/ir/ui";

export function createApp(): UIResult {
    return ui`
        <column id="root" style=${{ padding: 16 }}>
            <column id="wall" style=${{ layout: "masonry" }}
                    layoutParams=${{ columns: 2, gap: 8 }}>
                <view id="m1" style=${{ height: 60, backgroundColor: "#e41" }} />
                <view id="m2" style=${{ height: 30, backgroundColor: "#4a4" }} />
                <view id="m3" style=${{ height: 90, backgroundColor: "#36f" }} />
                <view id="m4" style=${{ height: 45, backgroundColor: "#f80" }} />
                <view id="m5" style=${{ height: 75, backgroundColor: "#a3c" }} />
                <view id="m6" style=${{ height: 40, backgroundColor: "#3ac" }} />
            </column>
            <view id="tail" style=${{ height: 20, backgroundColor: "#999" }} />
            <column id="gridwall" style=${{ layout: "grid", marginTop: 16 }}
                    layoutParams=${{ columns: 3, gap: 6 }}>
                <view id="c1" style=${{ height: 40, backgroundColor: "#e41" }} />
                <view id="c2" style=${{ height: 60, backgroundColor: "#4a4" }} />
                <view id="c3" style=${{ height: 30, backgroundColor: "#36f" }} />
                <view id="c4" style=${{ height: 50, backgroundColor: "#f80" }} />
                <view id="c5" style=${{ height: 45, backgroundColor: "#a3c" }} />
            </column>
            <view id="tail2" style=${{ height: 20, backgroundColor: "#444" }} />
        </column>
    `;
}
