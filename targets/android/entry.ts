// targets/android/entry.ts — entry embebido (se bundla a generated/elurApp.js)
// Evals en QuickJS-ng/Hermes: signals ya están en globalThis via elurSignals.js.

import { createReconciler } from "../../src/reconciler/reconciler";
import { createEmbeddedHost } from "../../src/backends/android";
import { createCounterApp } from "../../examples/counter/app";

// Elir app → IR → reconciler → ops → host → ElurBridge.flush → nativo
const app = createCounterApp();
const host = createEmbeddedHost(app.handlers);

createReconciler({
    ir: app.document,
    signals: app.signals,
    emit: host.emit,
    keyFns: {},
});

// Primer frame
host.flush();
