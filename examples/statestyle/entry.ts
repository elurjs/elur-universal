// examples/statestyle — probe ADR-0131 on-device: hover/pressed/
// disabled por pseudo-estado GTK, sin cruzar el puente JS.
import { mountApp } from "../../src/app/mount";
import { ui } from "../../src/ir/ui";

mountApp(ui`
    <column style=${{ flexDirection: "column", padding: 24, gap: 12 }}>
        <text id="t1" stateStyle=${{
        hovered: { color: "#1F6F8B", fontWeight: "bold", textDecoration: "underline" },
        pressed: { color: "#B3261E" },
    }}>pasa el ratón / pulsa aquí</text>
        <button stateStyle=${{
        hovered: { opacity: 0.75, translateY: -2 },
        pressed: { opacity: 0.5 },
    }}>botón con hover+pressed</button>
        <button disabled=${true} stateStyle=${{
        disabled: { opacity: 0.3 },
        pressed: { color: "#00ff00" },
    }}>disabled (pressed no debe ganar)</button>
        <text id="t2" stateStyle=${{
        pressed: { backgroundColor: "#FFF3CD", scaleX: 1.05, scaleY: 1.05 },
    }}>transform en pressed</text>
        <text id="t3" style=${{ rotate: 8, translateX: 30, scaleX: 1.4, scaleY: 1.4, color: "#8ab4ff" }}>rotate8 + translate30 + scale1.4</text>
    </column>
`);
