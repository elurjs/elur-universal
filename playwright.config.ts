import { defineConfig } from "@playwright/test";

// E2E vive solo en tests/e2e con convención *.spec.ts — nunca descubre
// suites de vitest (tests/unit/**/*.test.ts).
// webServer: build web + serve dist → la spec corre sobre el bundle real.
export default defineConfig({
    testDir: "./tests/e2e",
    testMatch: "**/*.spec.ts",
    use: { baseURL: "http://localhost:4173" },
    webServer: [
        {
            command: "bun run build:web && bun tests/e2e/serve.mjs",
            url: "http://localhost:4173",
            reuseExistingServer: false,
            timeout: 120_000,
        },
        {
            // SSR real para el corpus hostil (R3.5)
            command: "bun examples/ssr/serve.ts",
            url: "http://localhost:3417",
            reuseExistingServer: false,
            timeout: 60_000,
        },
    ],
});
