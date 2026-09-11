// Harness e2e: jsdom + HTML y bundle REALES del servidor :3417.
// Verifica hidratación (adopción), interacción, transiciones nav-*
// y animate — ejecutando el mismo JS que un navegador.
// Requiere `bun run examples/ssr/serve.ts` en :3417 — sin server, skip.
import { describe, it, expect } from "vitest";
import { JSDOM } from "jsdom";

const BASE = "http://localhost:3417";
const serverUp = await fetch(BASE + "/", { signal: AbortSignal.timeout(1500) })
    .then((r) => r.ok).catch(() => false);
const raf = (w: any) => new Promise((r) => w.requestAnimationFrame(r));

async function boot(url: string) {
    const html = await (await fetch(BASE + url)).text();
    const bundle = await (await fetch(BASE + "/_elur/client.js")).text();
    const dom = new JSDOM(html, {
        url: BASE + url, runScripts: "outside-only", pretendToBeVisual: true,
    });
    const w = dom.window as any;
    // WAAPI stub: jsdom no implementa element.animate
    const animateCalls: any[] = [];
    w.Element.prototype.animate = function (...args: any[]) {
        animateCalls.push({ el: this, args });
        return { finished: Promise.resolve(), cancel() { }, play() { } };
    };
    w.Element.prototype.getAnimations = function () { return []; };
    // jsdom no implementa canvas 2d — stub mínimo (los draw calls se
    // verifican en el unitario de canvas; aquí solo importa no explotar)
    w.HTMLCanvasElement.prototype.getContext = function () {
        return new Proxy({}, { get: () => () => undefined });
    };
    // fetch relativo → absoluto (el bundle llama /__elur-js/actions)
    const realFetch = fetch;
    w.fetch = (u: string, init?: any) =>
        realFetch(u.startsWith("http") ? u : BASE + u, init);
    const mutations: string[] = [];
    new w.MutationObserver((list: any[]) => {
        for (const m of list) if (m.type === "childList") mutations.push("childList");
    }).observe(w.document.body, { childList: true, subtree: true });
    w.eval(bundle);
    await raf(w); await raf(w);
    return { w, animateCalls, mutations, dom };
}

describe.skipIf(!serverUp)("e2e :3417 (bundle real)", () => {
    it("hidratación adopta sin mutaciones + botones vivos", async () => {
        const { w, mutations } = await boot("/");
        expect(mutations.length).toBe(0);                     // adopción pura
        const counter = () => [...w.document.querySelectorAll("[data-elur-type='text']")]
            .find((h: any) => h.textContent?.includes("Contador"));
        expect(counter()?.textContent).toContain("Contador: 5");
        const btn = [...w.document.querySelectorAll("button")]
            .find((b: any) => b.textContent?.includes("+1"))!;
        btn.click();
        await raf(w); await raf(w);
        expect(counter()?.textContent).toContain("Contador: 6");
    });

    it("animate prop reproduce WAAPI en items (fade-in al montar)", async () => {
        const { w, animateCalls } = await boot("/");
        // Los <row animate=…> de la lista reprodujeron su spec al hidratar
        expect(animateCalls.length).toBeGreaterThan(0);
        expect(animateCalls[0].args[0][0]).toHaveProperty("opacity", 0);
    });

    it("nav-push anima la pantalla entrante (transición system)", async () => {
        const { w, animateCalls } = await boot("/");
        animateCalls.length = 0;
        const nav = [...w.document.querySelectorAll("button")]
            .find((b: any) => b.textContent.includes("item 42"))!;
        nav.click();
        await new Promise((r) => setTimeout(r, 10));
        await raf(w); await raf(w);
        expect(w.document.body.textContent).toContain("Item 42");
        // la op nav-push disparó el slide-in sobre la nueva pantalla
        const slide = animateCalls.find((c) =>
            String(c.args[0]?.[0]?.transform ?? "").includes("translateX(100%)"));
        expect(slide).toBeDefined();
    });

    it("swipe-back: edge-drag conduce ambas pantallas y hace pop", async () => {
        const { w, animateCalls } = await boot("/");
        // push a /items/42 primero — el gesto necesita stack ≥ 2
        const nav = [...w.document.querySelectorAll("button")]
            .find((b: any) => b.textContent.includes("item 42"))!;
        nav.click();
        await new Promise((r) => setTimeout(r, 10));
        await raf(w); await raf(w);
        expect(w.document.body.textContent).toContain("Item 42");

        const shell = w.document.querySelector("[data-elur-type='shell']")!;
        Object.defineProperty(shell, "clientWidth", { value: 400, configurable: true });
        const fire = (type: string, clientX: number) => {
            const e = new w.Event(type, { bubbles: true });
            e.clientX = clientX; e.pointerId = 1;
            shell.dispatchEvent(e);
        };
        fire("pointerdown", 8);
        fire("pointermove", 250);   // >33% de 400
        fire("pointerup", 250);
        await new Promise((r) => setTimeout(r, 30));
        await raf(w); await raf(w);
        await new Promise((r) => setTimeout(r, 250));  // settle + commit
        await raf(w); await raf(w);
        // pop commiteado: home visible de nuevo, item42 destruido
        expect(w.document.body.textContent).toContain("Contador");
        expect(w.document.body.textContent).not.toContain("Item 42");
        // el settle usó WAAPI sobre la top (drag→rest)
        const settle = animateCalls.find((c) =>
            String(c.args[0]?.[0]?.transform ?? "").includes("translateX"));
        expect(settle).toBeDefined();
    });

    it("worklet conduce opacity por frame tras hidratar (ADR-0025)", async () => {
        const { w } = await boot("/");
        const el = [...w.document.querySelectorAll("[data-elur-type='text']")]
            .find((h: any) => h.textContent?.includes("pulso por worklet"))!;
        expect(el).toBeDefined();
        const before = parseFloat(el.style.opacity);
        expect(before).toBeCloseTo(0.4, 1);              // valor resuelto en SSR
        // MainThreadRunner (rAF) conduce el worklet → opacity diverge de 0.4
        // (ease-in-out 1200ms: a mitad de ciclo opacity ≈ 0.7)
        await new Promise((r) => setTimeout(r, 700));
        await raf(w); await raf(w);
        const after = parseFloat(el.style.opacity);
        expect(after).toBeGreaterThan(0.45);            // divergió del SSR
        expect(after).toBeLessThanOrEqual(1);           // dentro del rango
    });

    it("withSpring anima fontSize del contador al pulsar +1 (ADR-0025)", async () => {
        const { w } = await boot("/");
        const el = [...w.document.querySelectorAll("[data-elur-type='text']")]
            .find((h: any) => h.textContent?.includes("Contador:"))!;
        expect(el.style.fontSize).toBe("18px");          // resuelto en SSR
        const btn = [...w.document.querySelectorAll("button")]
            .find((b: any) => b.textContent.includes("+1"))!;
        btn.click();
        await new Promise((r) => setTimeout(r, 200));
        await raf(w); await raf(w);
        const mid = parseFloat(el.style.fontSize);
        expect(mid).toBeGreaterThan(18);                 // spring en vuelo
        await new Promise((r) => setTimeout(r, 1500));
        await raf(w); await raf(w);
        // count es estado de módulo compartido entre boots — el reposo es
        // 18 + min(count,12) con el count real del texto renderizado
        const n = parseInt(el.textContent.match(/Contador: (\d+)/)![1], 10);
        expect(parseFloat(el.style.fontSize)).toBe(18 + Math.min(n, 12));
    });

    it("/about → delega a documento sin destruir la home", async () => {
        // location.assign no es espeable en jsdom (prop no configurable);
        // la llamada en sí la cubre el unitario de screen-host. Aquí se
        // verifica el contrato observable: el SPA no destruye el DOM —
        // queda para el reload a la página kit.
        const { w } = await boot("/");
        const btn = [...w.document.querySelectorAll("button")]
            .find((b: any) => b.textContent.includes("/about"))!;
        btn.click();
        await new Promise((r) => setTimeout(r, 10));
        await raf(w); await raf(w);
        expect(w.document.body.textContent).toContain("Contador");
    });
});
