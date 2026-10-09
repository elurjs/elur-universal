// examples/spans — probe ADR-0147 on-device: rich text por rangos
// (weight/color/decoration/size) + href inline → __elur_span_href.
// El log reporta la url que el host despacha al clickar el link.
import { signal } from "@elurjs/core/signals";
import { mountApp } from "../../src/app/mount";
import { setLinkNavigator, ui } from "../../src/ir/ui";

const log = signal("log");
const dyn = signal("dinámico");

setLinkNavigator((href) => { log.value = `href:${href}`; });

mountApp(ui`
    <column style=${{ flexDirection: "column", padding: 24, gap: 12 }}>
        <text spans=${[
        { start: 0, end: 4, style: { fontWeight: "bold" } },
        { start: 5, end: 9, style: { color: "#1F6F8B" } },
        { start: 10, end: 18, style: { fontStyle: "italic", textDecoration: "underline" } },
    ]}>hola marea bonita</text>
        <text spans=${[
        { start: 0, end: 6, style: { fontSize: 22, color: "#B3261E" }, href: "/puerto/gijon" },
        { start: 7, end: 14, style: { backgroundColor: "#FFF3CD", letterSpacing: 3 } },
    ]}>pincha aquí para navegar</text>
        <text spans=${[{ start: 0, end: 8, style: { fontWeight: "bold", fontSize: 18 } }]}>${dyn}</text>
        <button @press=${() => { dyn.value = dyn.value === "dinámico" ? "CAMBIADO!" : "dinámico"; }}>re-materializar</button>
        <text>${log}</text>
    </column>
`);
