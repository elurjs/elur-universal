import { defineConfig } from "@playwright/test";

// E2E vive solo en tests/e2e con convención *.spec.ts — nunca descubre
// suites de vitest (tests/unit/**/*.test.ts).
export default defineConfig({
    testDir: "./tests/e2e",
    testMatch: "**/*.spec.ts",
});
