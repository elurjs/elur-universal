// examples/anim — probe ADR-0023 on-device: `animate` declarativo.
// 1) fade-in+slide al mount (opacity + translateX),
// 2) pulso infinito (iterations:-1 + direction:"alternate" + scale),
// 3) exit-anim: el botón alterna un chip con animate-exit (fade+drop).
import { signal } from "@elurjs/core/signals";
import { mountApp } from "../../src/app/mount";
import { ui } from "../../src/ir/ui";

const chip = signal(true);
const log = signal("listo");

mountApp(ui`
    <column style=${{ flexDirection: "column", padding: 24, gap: 14 }}>
        <text animate=${{
        keyframes: [{ opacity: 0, translateX: -60 }, { opacity: 1, translateX: 0 }],
        duration: 700,
        easing: "ease-out",
    }}
              style=${{ fontSize: 15, color: "#8ab4ff" }}>entrada: fade+slide</text>
        <text animate=${{
        keyframes: [{ scaleX: 1, scaleY: 1 }, { scaleX: 1.25, scaleY: 1.25 }],
        duration: 500,
        iterations: -1,
        direction: "alternate",
        easing: "ease-in-out",
    }}
              style=${{ fontSize: 15, color: "#f78c6c" }}>pulso infinito</text>
        <button @press=${() => {
        chip.value = !chip.value;
        log.value = chip.value ? "chip montado" : "chip saliendo…";
    }}>toggle chip</button>
        ${() => (chip.value ? ui`
            <text animate=${{
            keyframes: [{ opacity: 0 }, { opacity: 1 }],
            duration: 300,
        }}
                  animate-exit=${{
            keyframes: [{ opacity: 1, translateY: 0 }, { opacity: 0, translateY: 30 }],
            duration: 450,
            easing: "ease-in",
        }}
                  style=${{ color: "#ffd866" }}>chip con enter+exit</text>` : null)}
        <text>${log}</text>
    </column>
`);

// Auto-verificación sin input: saca el chip a los 2s (exit-anim) y lo
// vuelve a montar a los 3.5s (enter-anim del replay).
setTimeout(() => { chip.value = false; log.value = "chip saliendo…"; }, 2000);
setTimeout(() => { chip.value = true; log.value = "chip montado"; }, 3500);
