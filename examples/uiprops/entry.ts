// examples/uiprops — medición UIA on-device de props approx en Windows:
// dir rtl (orden de hijos), scrollTop/scrollLeft programáticos
// (ScrollPattern tras ChangeView), shortcut (SendKeys → emit),
// readOnly (ValuePattern.IsReadOnly), load de image con data-URI
// (ImageOpened), focused inicial. Marca [uiprops] en el log.
import { mountApp } from "../../src/app/mount";
import { signal } from "@elurjs/core/signals";
import { ui } from "../../src/ir/ui";
import { createNodeRef } from "../../src/runtime/environment";

const evt = signal("evt: —");
const scrollPos = signal(0);
const hscrollPos = signal(0);

const PNG_1PX =
    "data:image/png;base64," +
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

const log = (m: string) => console.log("[uiprops] " + m);

const svRef = createNodeRef();

mountApp(ui`
    <scroll-view ref=${svRef} scrollTop=${() => scrollPos.value}
        style=${{ flexGrow: 1, backgroundColor: "#0f172a", padding: 12 }}>
        <column style=${{ gap: 10 }}>
            <text style=${{ color: "#f9fafb" }}>uiprops</text>
            <row dir="rtl" label="rtl-row" style=${{ gap: 8 }}>
                <text style=${{ color: "#fff" }}>primero</text>
                <text style=${{ color: "#fff" }}>segundo</text>
            </row>
            <text-input label="ro-input" readOnly=${true} value="solo lectura"
                style=${{ height: 34 }} />
            <text-input label="rw-input" placeholder="escribe" focused=${true}
                style=${{ height: 34 }} />
            <button label="scroll+120" shortcut="ctrl+s"
                @press=${() => { scrollPos.value = 120; log("scrollTop set 120"); }}
                @shortcut=${(e: unknown) => {
                    evt.value = "evt shortcut: " + JSON.stringify(e);
                    log("shortcut fired");
                }}>
                <text>scroll+</text>
            </button>
            <image src=${PNG_1PX} label="img1" style=${{ width: 32, height: 32 }}
                @load=${(e: unknown) => {
                    evt.value = "evt load: " + JSON.stringify(e);
                    log("load " + JSON.stringify(e));
                }}
                @error=${(e: unknown) => log("imgerr " + JSON.stringify(e))} />
            <scroll-view horizontal=${true} label="hscroll"
                scrollLeft=${() => hscrollPos.value}
                style=${{ height: 56 }}>
                <row style=${{ gap: 8 }}>
                    ${[...Array(20)].map((_, i) => ui`<text style=${{ color: "#fde68a" }}>col${i}</text>`)}
                </row>
            </scroll-view>
            <button label="hscroll+150"
                @press=${() => { hscrollPos.value = 150; log("scrollLeft set 150"); }}>
                <text>h+</text>
            </button>
            <text style=${{ color: "#a5f3fc" }}>${() => evt.value}</text>
            ${[...Array(40)].map((_, i) => ui`<text style=${{ color: "#9ca3af" }}>fila ${i}</text>`)}
        </column>
    </scroll-view>
`);
