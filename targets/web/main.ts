// targets/web/main.ts — entry web (se bundla a targets/web/dist/app.js)

import { renderIR } from "../../src/backends/web";
import { createCounterApp } from "../../examples/counter/app";

const app = createCounterApp();

renderIR({
    container: document.getElementById("root") as HTMLElement,
    ir: app.document,
    signals: app.signals,
    handlers: app.handlers,
});
