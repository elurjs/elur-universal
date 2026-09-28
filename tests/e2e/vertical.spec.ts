// tests/e2e/vertical.spec.ts — E2E de la app vertical web (R7.5):
// misma fuente que Android — lista keyed + formulario + tabs + plugin
// i18n + host object kv sobre localStorage real del navegador.
// Requiere dist construido con `--app examples/vertical/entry.web.ts`
// (ver E2E_APP en playwright.config.ts).

import { test, expect } from "@playwright/test";

// Corre solo cuando el webServer construyó el vertical:
//   E2E_APP="--app examples/vertical/entry.web.ts" bunx playwright test
test.skip(
    !process.env.E2E_APP?.includes("vertical"),
    "requiere E2E_APP=--app examples/vertical/entry.web.ts",
);

test("vertical web: mount + kv persistencia real tras reload", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Expenses" })).toBeVisible();
    await expect(page.getByText("4 expenses")).toBeVisible();

    await page.getByRole("button", { name: "Totales" }).click();
    await expect(page.getByText(/store: localStorage · last: —/)).toBeVisible();

    await page.getByRole("button", { name: "Lista" }).click();
    await page.getByPlaceholder("Concept…").fill("E2E web");
    await page.getByPlaceholder("Amount €").fill("12.34");
    await page.getByRole("button", { name: "Add" }).click();
    await expect(page.getByText("5 expenses")).toBeVisible();
    await expect(page.getByText("E2E web")).toBeVisible();

    // El host object kv persistió en localStorage real → reload
    // rehidrata desde disco (no hay semilla en JS de este dato).
    await page.reload();
    await expect(page.getByRole("heading", { name: "Expenses" })).toBeVisible();
    await expect(page.getByText("5 expenses")).toBeVisible();
    await expect(page.getByText("E2E web")).toBeVisible();

    await page.getByRole("button", { name: "Totales" }).click();
    await expect(page.getByText(/store: localStorage/)).toBeVisible();
    await expect(page.getByText(/Total: €[0-9]/)).toBeVisible();
});
