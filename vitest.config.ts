/// <reference types="vitest/config" />
import { resolve } from "node:path";
import { defineConfig } from "vite";

// Node por defecto — fuerza la invariante DOM-free en router/reconciler/
// transport (los mismos tests corren en QuickJS-ng). Los tests web llevan
// pragma `// @vitest-environment jsdom` en la primera línea.
export default defineConfig({
    resolve: {
        alias: {
            "@elurjs/universal/native": resolve(__dirname, "src/native/index.ts"),
            "@elurjs/universal/platform": resolve(__dirname, "src/platform.ts"),
            "@elurjs/universal/sdui": resolve(__dirname, "src/sdui/index.ts"),
            "@elurjs/universal": resolve(__dirname, "src/index.ts"),
        },
    },
    test: {
        environment: "node",
        include: ["tests/unit/**/*.test.ts"],
        // Levanta el servidor SSR de :3417 para la suite live (R0.4) —
        // sin skip silencioso: si no arranca, el run falla aquí.
        globalSetup: ["tests/unit/ssr-live-server.ts"],
    },
});
