// platform-view — vista nativa embebida resuelta por registry.
// Android: "web:webview" → WebView real. Web: → <iframe>.

import { signal } from "@elurjs/core/signals";
import { ui, type UIResult } from "../../src/ir/ui";

const PAGE = "data:text/html," + encodeURIComponent(
    "<html><body style='background:#1a237e;color:#fff;font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0'>" +
    "<h2>Hola desde WebView nativo</h2></body></html>",
);

export function createPlatformViewApp(): UIResult {
    const url = signal(PAGE);
    const visible = signal(true);

    const toggle = () => { visible.value = !visible.value; };

    return ui`
        <column id="root" style=${{ gap: 12, padding: 16 }}>
            <text as="h1">Platform View</text>
            <button @press=${toggle}><text>Toggle visible</text></button>
            <platform-view module="web" view="webview" url=${url}
                           style=${{ width: 320, height: 200 }} />
        </column>
    `;
}
