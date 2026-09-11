import { ui, type UIResult } from "../../../src/ir/ui";
import { html } from "@elurjs/core";
import type { ElurTemplate } from "@elurjs/core";

// Layout dual: el mismo archivo envuelve páginas universales (UIResult)
// y páginas kit (ElurTemplate) — cada rama devuelve el tipo que su
// pipeline espera.
export default function Layout({ children }: { children: UIResult | ElurTemplate }) {
    if ((children as ElurTemplate)?.__isElurTemplate) {
        return html`
            <main style="padding:16px;font-family:sans-serif">
                <nav style="padding:8px;background:#18181b;color:#fff">ELUR SSR · kit</nav>
                ${children}
            </main>`;
    }
    return ui`
        <column style=${{ padding: 16, gap: 8, fontFamily: "sans-serif" }}>
            <text as="nav" style=${{ padding: 8, backgroundColor: "#18181b", color: "#fff" }}>ELUR SSR · universal</text>
            ${children}
        </column>`;
}
