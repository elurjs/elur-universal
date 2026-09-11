/// <reference types="vitest/config" />
import { defineConfig } from "vite";

// Node por defecto — fuerza la invariante DOM-free en router/reconciler/
// transport (los mismos tests corren en QuickJS-ng). Los tests web llevan
// pragma `// @vitest-environment jsdom` en la primera línea.
export default defineConfig({
    test: {
        environment: "node",
        include: ["tests/unit/**/*.test.ts"],
    },
});
