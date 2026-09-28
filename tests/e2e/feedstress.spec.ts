// tests/e2e/feedstress.spec.ts — R0.3: primer E2E real sobre la app web
// construida (targets/web/dist). Valida el pipeline completo:
// ui`` → reconciler → DisplayOps → applier web → DOM, con click real.

import { test, expect, type Page, type Locator } from "@playwright/test";

function feedCounter(page: Page): Locator {
    return page.getByText(/Elur stress feed — \d+ items/);
}

async function readItemCount(counter: Locator): Promise<number> {
    const text = await counter.textContent();
    return Number(text?.match(/(\d+) items/)?.[1] ?? -1);
}

test.beforeEach(async ({ page }) => {
    await page.goto("/");
    // La ruta "/" resuelve de forma asíncrona (component lazy) — esperar
    // a que el feed monte.
    await expect(feedCounter(page)).toBeVisible();
});

test("click en +500 actualiza el contador del feed (click → update)", async ({ page }) => {
    const counter = feedCounter(page);
    const n0 = await readItemCount(counter);
    expect(n0).toBeGreaterThanOrEqual(0);

    await page.getByRole("button", { name: /Añadir 500/ }).click();

    await expect(page.getByText(`Elur stress feed — ${n0 + 500} items`)).toBeVisible();
});

test("navegación feed → detalle → back (smoke R0.5)", async ({ page }) => {
    const counter = feedCounter(page);
    const n0 = await readItemCount(counter);

    await page.getByRole("button", { name: /Añadir 500/ }).click();
    await expect(page.getByText(`Elur stress feed — ${n0 + 500} items`)).toBeVisible();

    // Click en "Ver" del primer item visible → ruta /item/:id
    await page.getByRole("button", { name: /^Ver/ }).first().click();
    await expect(page.getByText(/Detalle — /)).toBeVisible();

    // Back vía el botón de la app (router.back), no el del navegador
    await page.getByRole("button", { name: /Volver al feed/ }).click();
    await expect(feedCounter(page)).toBeVisible();
});
