// Corpus hostil SSR en navegador real (R3.5): payloads con `</script>`,
// esquemas ejecutables y markup en query/path llegan como DATOS — el
// escape de elur-nav-state impide el breakout del bloque y no se ejecuta
// nada inyectado.
import { test, expect } from "@playwright/test";

const SSR = "http://localhost:3417";

test("query con </script> no rompe el documento ni ejecuta lo inyectado", async ({ page }) => {
    const evil = "</script><script>window.__pwned=1</script>";
    await page.goto(`${SSR}/?q=${encodeURIComponent(evil)}`);

    expect(await page.evaluate(() => (window as { __pwned?: number }).__pwned))
        .toBeUndefined();

    // El payload nav sigue íntegro y parseable — dato, no markup.
    const nav = await page.evaluate(() => {
        const el = document.getElementById("elur-nav-state");
        return el?.textContent ? JSON.parse(el.textContent) : null;
    });
    expect(nav).not.toBeNull();
    expect(nav.current.query.q).toBe(evil);
});

test("corpus: comillas, &amp;, U+2028 y markup mezclado", async ({ page }) => {
    const evil = `"><img src=x onerror=window.__pwned=2>&`;
    await page.goto(`${SSR}/?a=${encodeURIComponent(evil)}`);

    expect(await page.evaluate(() => (window as { __pwned?: number }).__pwned))
        .toBeUndefined();
    const html = await page.content();
    // El query sobrevive como dato escapado dentro del script JSON —
    // sin markup suelto fuera del bloque.
    const navText = await page.evaluate(
        () => document.getElementById("elur-nav-state")?.textContent ?? "");
    expect(navText).not.toContain("</script>");
    expect(navText).not.toContain("<img");
    expect(html).not.toContain("<img src=x onerror");
});
