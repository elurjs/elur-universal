// examples/cliprad — probe overflow:hidden + borderRadius:
// hijo rojo más alto que el padre; esquinas deben recortar redondeadas.
import { mountApp } from "../../src/app/mount";
import { ui } from "../../src/ir/ui";

mountApp(ui`
    <column style=${{ flexDirection: "column", padding: 24, gap: 16 }}>
        <column style=${{ width: 160, height: 80, borderRadius: 40, overflow: "hidden", backgroundColor: "#0a0" }}>
            <column style=${{ width: 160, height: 200, backgroundColor: "#e33" }} />
        </column>
        <column style=${{ width: 160, height: 80, borderRadius: 8, overflow: "hidden", backgroundColor: "#0a0" }}>
            <column style=${{ width: 200, height: 200, backgroundColor: "#36e" }} />
        </column>
        <text>Sin clip deberían ser rectangulos solidos</text>
    </column>
`);
