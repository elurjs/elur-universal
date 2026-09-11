// Página kit (html``) — convive con las universales bajo el mismo
// file-based routing. El handler la detecta (ElurTemplate, no UIResult)
// y delega a renderPage de kit: loaders, metadata y el layout dual.
import { html } from "@elurjs/core";

export function generateMetadata() {
    return { title: "About — página kit" };
}

export default function About() {
    return html`
        <section>
            <h1>Esta página es <code>html</code> de kit</h1>
            <p>Servida por <code>renderPage</code> de @elurjs/kit dentro del
               mismo handler — sin hidratación universal (SSR + forms).</p>
            <p><a href="/">← Volver a la home universal</a></p>
        </section>`;
}
