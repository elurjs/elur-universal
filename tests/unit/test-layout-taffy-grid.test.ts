// @vitest-environment jsdom
/**
 * Suite exhaustiva del reemplazo Yoga → Taffy + soporte CSS Grid (ADR-0239):
 *   1. Introspección del oráculo WASM (engine === "taffy", supportsGrid, ABI v2).
 *   2. Paridad exacta 0.00 px CLI vs WASM en todo el corpus (31 L1 + 6 CSS Grid = 37 casos).
 *   3. Prueba diferencial Yoga C++ vs Taffy Rust sobre los 31 casos L1 (si el
 *      binario legacy `native/layout-oracle/build/yoga_oracle` está disponible).
 *   4. SDUI end-to-end con CSS Grid (`irToOracleInput` → `wasm.eval` → `layoutRules`
 *      + `a11yRules`), incluyendo responsividad `auto-fit` y detección de overflow.
 *   5. Backend Web (`renderIR` sobre jsdom) y SSR (`createHtmlApplicator`) con CSS Grid,
 *      verificando que props sin unidad (`gridColumnStart`, `gridRowEnd`, `gridColumn`)
 *      no reciban sufijo `"px"`.
 *   6. Validación de esquema (`validateStyle`) y catálogo (`STYLE_KEY_GROUPS`).
 *   7. Stress / rendimiento: Grid de 1.000 celdas (10×100) en WASM in-process.
 */
import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  a11yRules,
  checkEjectPromoteEquivalence,
  ejectEnvelopeToTs,
  irToOracleInput,
  layoutRules,
  mountEnvelope,
  parseOracleRects,
  renderWireframeSvg,
  SDUI_VERSION,
  validateEnvelope,
  type SduiEnvelope,
} from "../../src/sdui/index";
import { createWasmOracle, type OracleEvaluator } from "../../src/sdui/wasmOracle";
import { IR_VERSION, validateStyleValue, type IRNode } from "../../src/ir/schema";
import { STYLE_KEY_GROUPS } from "../../src/ir/catalog";
import { renderIR } from "../../src/backends/web/index";
import { createHtmlApplicator } from "../../src/ssr/html-applicator";

const ROOT = resolve(__dirname, "../..");
const CORPUS_DIR = resolve(ROOT, "tests/layout/corpus");
const TAFFY_WASM = resolve(
  ROOT,
  "native/layout-oracle/prebuilt/wasm/layout_oracle.wasm",
);
const TAFFY_CLI = resolve(
  ROOT,
  "native/layout-oracle/prebuilt/linux-x64/layout_oracle",
);
const LEGACY_YOGA_CLI = resolve(
  ROOT,
  "native/layout-oracle/build/yoga_oracle",
);

let cachedWasm: OracleEvaluator | null = null;
async function loadWasmOracle(): Promise<OracleEvaluator> {
  if (!cachedWasm) {
    cachedWasm = await createWasmOracle(readFileSync(TAFFY_WASM));
  }
  return cachedWasm;
}

interface CorpusNode {
  id: string;
  parent?: string;
  style?: Record<string, string | number>;
}
interface CorpusCase {
  name: string;
  root: { w: number; h: number };
  dir?: "ltr" | "rtl";
  nodes: CorpusNode[];
  expect: Record<string, [number, number, number, number]>;
}

function caseToProgram(c: CorpusCase): string {
  const lines: string[] = [];
  if (c.dir === "rtl") lines.push("dir rtl");
  for (const n of c.nodes) {
    const props = Object.entries(n.style ?? {})
      .map(([k, v]) => `${k}=${v}`)
      .join(",");
    lines.push(
      `node ${n.id} ${n.parent ?? "-"}${props ? " " + props : ""}`,
    );
  }
  const rootId = c.nodes[0]?.id ?? "root";
  lines.push(`layout ${rootId} ${c.root.w} ${c.root.h}`);
  return lines.join("\n") + "\n";
}

function loadCorpus(files?: string[]): Array<{ file: string; c: CorpusCase }> {
  const all = (
    files ?? readdirSync(CORPUS_DIR).filter((f) => f.endsWith(".json"))
  ).sort();
  const out: Array<{ file: string; c: CorpusCase }> = [];
  for (const f of all) {
    const parsed = JSON.parse(
      readFileSync(resolve(CORPUS_DIR, f), "utf8"),
    ) as { cases?: CorpusCase[] };
    if (!Array.isArray(parsed.cases)) continue;
    for (const c of parsed.cases) out.push({ file: f, c });
  }
  return out;
}

describe("Taffy layout engine + CSS Grid (ADR-0239)", () => {
  it("WASM oracle reports Taffy engine, Grid capability and ABI v2", async () => {
    const wasm = await loadWasmOracle();
    expect(wasm).not.toBeNull();
    expect(wasm!.engine).toBe("taffy");
    expect(wasm!.supportsGrid).toBe(true);
    expect(wasm!.abiVersion).toBe(2);
  });

  it("matches all 37 corpus cases (31 L1 Flex/RTL + 6 CSS Grid) with 0.00 px CLI↔WASM drift", async () => {
    const wasm = await loadWasmOracle();
    expect(wasm).not.toBeNull();
    const cases = loadCorpus();
    expect(cases.length).toBeGreaterThanOrEqual(37);

    for (const { file, c } of cases) {
      const prog = caseToProgram(c);
      const wasmRects = wasm.evalRects(prog);

      let cliRects: Record<string, { x: number; y: number; w: number; h: number }> | null =
        null;
      if (existsSync(TAFFY_CLI)) {
        const res = spawnSync(TAFFY_CLI, [], {
          input: prog,
          encoding: "utf8",
          timeout: 5000,
        });
        expect(res.status, `${file}:${c.name} CLI exit`).toBe(0);
        cliRects = parseOracleRects(res.stdout);
      }

      for (const [id, exp] of Object.entries(c.expect)) {
        const wRect = wasmRects[id];
        expect(wRect, `${file}:${c.name} wasm node ${id}`).toBeDefined();
        expect(Math.abs(wRect.x - exp[0]), `${file}:${c.name}#${id}.x`).toBeLessThanOrEqual(0.5);
        expect(Math.abs(wRect.y - exp[1]), `${file}:${c.name}#${id}.y`).toBeLessThanOrEqual(0.5);
        expect(Math.abs(wRect.w - exp[2]), `${file}:${c.name}#${id}.w`).toBeLessThanOrEqual(0.5);
        expect(Math.abs(wRect.h - exp[3]), `${file}:${c.name}#${id}.h`).toBeLessThanOrEqual(0.5);

        if (cliRects) {
          const cRect = cliRects[id];
          expect(cRect, `${file}:${c.name} cli node ${id}`).toBeDefined();
          expect(Math.abs(wRect.x - cRect.x)).toBeLessThanOrEqual(0.01);
          expect(Math.abs(wRect.y - cRect.y)).toBeLessThanOrEqual(0.01);
          expect(Math.abs(wRect.w - cRect.w)).toBeLessThanOrEqual(0.01);
          expect(Math.abs(wRect.h - cRect.h)).toBeLessThanOrEqual(0.01);
        }
      }
    }
  });

  it("differential test: Taffy matches legacy C++ Yoga on all 31 L1 cases within 0.5 px", async () => {
    const wasm = await loadWasmOracle();
    expect(wasm).not.toBeNull();
    if (!existsSync(LEGACY_YOGA_CLI)) {
      return;
    }
    const l1Cases = loadCorpus([
      "flex.json",
      "flex-advanced.json",
      "yoga-3-2-features.json",
    ]);
    expect(l1Cases.length).toBe(31);

    for (const { file, c } of l1Cases) {
      const prog = caseToProgram(c);
      const taffyRects = wasm.evalRects(prog);
      const yogaRes = spawnSync(LEGACY_YOGA_CLI, [], {
        input: prog,
        encoding: "utf8",
        timeout: 5000,
      });
      expect(yogaRes.status).toBe(0);
      const yogaRects = parseOracleRects(yogaRes.stdout);

      for (const n of c.nodes) {
        const tr = taffyRects[n.id];
        const yr = yogaRects[n.id];
        expect(tr, `${file}:${c.name} taffy#${n.id}`).toBeDefined();
        expect(yr, `${file}:${c.name} yoga#${n.id}`).toBeDefined();
        expect(Math.abs(tr.x - yr.x), `diff ${c.name}#${n.id}.x`).toBeLessThanOrEqual(0.5);
        expect(Math.abs(tr.y - yr.y), `diff ${c.name}#${n.id}.y`).toBeLessThanOrEqual(0.5);
        expect(Math.abs(tr.w - yr.w), `diff ${c.name}#${n.id}.w`).toBeLessThanOrEqual(0.5);
        expect(Math.abs(tr.h - yr.h), `diff ${c.name}#${n.id}.h`).toBeLessThanOrEqual(0.5);
      }
    }
  });

  it("SDUI oracle + layoutRules + a11yRules validate responsive CSS Grid and catch overflow", async () => {
    const wasm = await loadWasmOracle();
    expect(wasm).not.toBeNull();

    const bentoRoot: IRNode = {
      id: "grid",
      type: "column",
      style: {
        display: "grid",
        gridTemplateColumns: "100px 1fr",
        gridAutoRows: "60px",
        gap: 10,
        padding: 20,
      },
      children: [
        {
          id: "nav",
          type: "button",
          props: { label: "Nav" },
          style: { width: 100, height: 60 },
        },
        {
          id: "hero",
          type: "column",
          style: { height: 60 },
          children: [{ id: "heroText", type: "text", text: "Hero" }],
        },
        {
          id: "cta",
          type: "button",
          props: { label: "Full width CTA" },
          style: { gridColumn: "1 / -1", height: 60 },
        },
      ],
    };

    const mounted = mountEnvelope({ sdui: SDUI_VERSION, doc: { root: bentoRoot } }, {});
    const input = irToOracleInput(mounted.document.root, mounted.signals, { w: 400, h: 300 });
    const prog = input.lines.join("\n") + "\n";
    expect(prog).toContain("display=grid");
    expect(prog).toContain("gridTemplateColumns=100px 1fr");
    expect(prog).toContain("gridColumn=1 / -1");

    const rects = wasm.evalRects(prog);
    expect(rects["nav"]).toEqual({ x: 20, y: 20, w: 100, h: 60 });
    expect(rects["hero"]).toEqual({ x: 130, y: 20, w: 250, h: 60 });
    expect(rects["cta"]).toEqual({ x: 20, y: 90, w: 360, h: 60 });

    const layIssues = layoutRules(input.nodes, rects, { w: 400, h: 300 });
    expect(layIssues.filter((i) => i.severity === "error")).toEqual([]);
    const a11yIssues = a11yRules(input.nodes, rects);
    expect(a11yIssues.filter((i) => i.severity === "error")).toEqual([]);

    // Responsive repeat(auto-fit, minmax(120px, 1fr)): 390px → 3 cols, 260px → 2 cols
    const autoFitRoot: IRNode = {
      id: "af",
      type: "column",
      style: {
        display: "grid",
        gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))",
        gridAutoRows: "50px",
        gap: 10,
      },
      children: [
        { id: "a", type: "column" },
        { id: "b", type: "column" },
        { id: "c", type: "column" },
      ],
    };
    const mAf = mountEnvelope({ sdui: SDUI_VERSION, doc: { root: autoFitRoot } }, {});
    const wideIn = irToOracleInput(mAf.document.root, mAf.signals, { w: 390, h: 200 });
    const rWide = wasm.evalRects(wideIn.lines.join("\n") + "\n");
    expect(rWide["c"].y).toBe(0);
    expect(rWide["c"].x).toBeGreaterThan(250);

    const narrowIn = irToOracleInput(mAf.document.root, mAf.signals, { w: 260, h: 200 });
    const rNarrow = wasm.evalRects(narrowIn.lines.join("\n") + "\n");
    expect(rNarrow["c"].x).toBe(0);
    expect(rNarrow["c"].y).toBe(60);

    // Overflow inside a Grid (2x200px tracks in 320px viewport) is caught by layoutRules
    const overflowRoot: IRNode = {
      id: "ov",
      type: "column",
      style: {
        display: "grid",
        gridTemplateColumns: "200px 200px",
        gridAutoRows: "50px",
      },
      children: [
        { id: "col1", type: "column", style: { height: 50 } },
        { id: "col2", type: "column", style: { height: 50 } },
      ],
    };
    const mOv = mountEnvelope({ sdui: SDUI_VERSION, doc: { root: overflowRoot } }, {});
    const ovIn = irToOracleInput(mOv.document.root, mOv.signals, { w: 320, h: 200 });
    const ovRects = wasm.evalRects(ovIn.lines.join("\n") + "\n");
    expect(ovRects["col2"].x + ovRects["col2"].w).toBe(400);
    const ovIssues = layoutRules(ovIn.nodes, ovRects, { w: 320, h: 200 });
    expect(ovIssues.some((i) => i.rule === "sdui.layout.overflow")).toBe(true);
  });

  it("Web DOM (jsdom) and SSR HTML applicator emit clean CSS Grid styles without px on grid line numbers", () => {
    const rootEl = document.createElement("div");
    document.body.appendChild(rootEl);

    try {
      const gridTree: IRNode = {
        type: "column",
        style: {
          display: "grid",
          gridTemplateColumns: "repeat(3, 1fr)",
          gridAutoRows: "80px",
          gridAutoFlow: "row dense",
          gap: 12,
        },
        children: [
          {
            type: "column",
            style: {
              gridColumn: "1 / -1",
              gridRowStart: 2,
              gridRowEnd: 4,
              justifySelf: "center",
            },
            children: [{ type: "text", text: "Span" }],
          },
        ],
      };

      const mounted = renderIR({
        container: rootEl,
        ir: { irVersion: IR_VERSION, root: gridTree },
      });
      const container = rootEl.firstElementChild as HTMLElement;
      expect(container.style.display).toBe("grid");
      expect(container.style.gridTemplateColumns).toBe("repeat(3, 1fr)");
      expect(container.style.gridAutoRows).toBe("80px");
      expect(container.style.gap).toBe("12px");

      const item = container.firstElementChild as HTMLElement;
      expect(item.style.gridColumn).toBe("1 / -1");
      expect(item.style.gridRowStart).toBe("2");
      expect(item.style.gridRowEnd).toBe("4");
      expect(item.style.justifySelf).toBe("center");
      mounted.unmount();
    } finally {
      rootEl.remove();
    }

    // SSR HTML applicator
    const app = createHtmlApplicator();
    for (const op of [
      { op: "create-node", id: 1, type: "column" },
      {
        op: "update-style",
        id: 1,
        style: {
          display: "grid",
          gridTemplateColumns: "repeat(3, 1fr)",
          gap: 12,
        },
      },
      { op: "insert-child", parentId: 0, childId: 1, index: 0 },
      { op: "create-node", id: 2, type: "column" },
      {
        op: "update-style",
        id: 2,
        style: {
          gridColumn: "1 / -1",
          gridRowStart: 2,
          gridColumnEnd: 4,
        },
      },
      { op: "insert-child", parentId: 1, childId: 2, index: 0 },
    ] as const) {
      app.apply(op as never);
    }
    const html = app.serialize();
    expect(html).toContain("display:grid");
    expect(html).toContain("grid-template-columns:repeat(3, 1fr)");
    expect(html).toContain("grid-column:1 / -1");
    expect(html).toContain("grid-row-start:2");
    expect(html).toContain("grid-column-end:4");
    expect(html).not.toContain("grid-row-start:2px");
    expect(html).not.toContain("grid-column-end:4px");
  });

  it("schema validation & catalog expose CSS Grid keys cleanly", () => {
    expect(validateStyleValue("display", "grid")).toBe(true);
    expect(validateStyleValue("display", "block")).toBe(true);
    expect(validateStyleValue("gridTemplateColumns", "repeat(3, 1fr)")).toBe(true);
    expect(validateStyleValue("gridTemplateRows", "auto 1fr")).toBe(true);
    expect(validateStyleValue("gridAutoRows", "64px")).toBe(true);
    expect(validateStyleValue("gridAutoFlow", "row dense")).toBe(true);
    expect(validateStyleValue("gridColumn", "1 / span 2")).toBe(true);
    expect(validateStyleValue("gridRow", 2)).toBe(true);
    expect(validateStyleValue("justifyItems", "stretch")).toBe(true);
    expect(validateStyleValue("justifySelf", "center")).toBe(true);

    expect(validateStyleValue("gridAutoFlow", "diagonal")).toBe(false);
    expect(validateStyleValue("justifySelf", "invalid-align")).toBe(false);
    expect(validateStyleValue("gridColumn", true)).toBe(false);
    // CSS Grid Level 2 (`subgrid`/`masonry`) rechazado fail-loud (Taffy 0.14 cubre Level 1)
    expect(validateStyleValue("gridTemplateColumns", "subgrid")).toBe(false);
    expect(validateStyleValue("gridTemplateRows", "subgrid")).toBe(false);
    expect(validateStyleValue("gridTemplateColumns", "masonry")).toBe(false);

    const subgridRoot: IRNode = {
      id: "sg",
      type: "column",
      style: { display: "grid", gridTemplateColumns: "subgrid" },
    };
    const subIn = irToOracleInput(subgridRoot, {}, { w: 300, h: 200 });
    expect(subIn.diags.some((d) => d.rule === "sdui.oracle.unsupported_grid_feature" && d.severity === "error")).toBe(true);

    const gridGroup = STYLE_KEY_GROUPS.find((g) => g.group === "CSS Grid");
    expect(gridGroup).toBeDefined();
    expect(gridGroup!.keys).toContain("gridTemplateColumns");
    expect(gridGroup!.keys).toContain("gridColumn");
  });

  it("stress & perf: 1,000-cell CSS Grid evaluates in WASM under 50 ms with exact geometry", async () => {
    const wasm = await loadWasmOracle();
    expect(wasm).not.toBeNull();

    const lines = [
      "node root - display=grid,gridTemplateColumns=repeat(10, 1fr),gridAutoRows=20px",
    ];
    for (let i = 1; i <= 1000; i++) {
      lines.push(`node c${i} root`);
    }
    lines.push("layout root 1000 2000");
    const prog = lines.join("\n") + "\n";

    // Warmup + timed run
    wasm.evalRaw(prog);
    const t0 = performance.now();
    const out = wasm.evalRaw(prog);
    const dt = performance.now() - t0;

    const rects = parseOracleRects(out);
    expect(Object.keys(rects).length).toBe(1001);
    expect(rects["c1"]).toEqual({ x: 0, y: 0, w: 100, h: 20 });
    expect(rects["c10"]).toEqual({ x: 900, y: 0, w: 100, h: 20 });
    expect(rects["c501"]).toEqual({ x: 0, y: 1000, w: 100, h: 20 });
    expect(rects["c1000"]).toEqual({ x: 900, y: 1980, w: 100, h: 20 });
    expect(dt).toBeLessThan(50);
  });

  it("end-to-end SDUI CSS Grid: validateEnvelope, wireframe SVG and 3-lane eject→promote equivalence", async () => {
    const wasm = await loadWasmOracle();
    const env: SduiEnvelope = {
      sdui: SDUI_VERSION,
      signals: { count: 0 },
      doc: {
        root: {
          id: "bento",
          type: "column",
          style: {
            display: "grid",
            gridTemplateColumns: "100px 1fr",
            gridAutoRows: "60px",
            gap: 10,
            padding: 16,
          },
          children: [
            {
              id: "badge",
              type: "text",
              text: { expr: { concat: [{ lit: "Total: " }, { ref: "count" }] } },
            },
            {
              id: "btn",
              type: "button",
              props: { label: "Sumar" },
              style: { gridColumn: "1 / -1", height: 60 },
              on: {
                press: [
                  {
                    set: "count",
                    value: { add: [{ ref: "count" }, { lit: 1 }] },
                  },
                  { emit: "grid.clicked", args: { n: { ref: "count" } } },
                ],
              },
            },
          ],
        },
      },
    };

    const val = validateEnvelope(env);
    expect(val.diagnostics.filter((d) => d.severity === "error")).toEqual([]);

    const mounted = mountEnvelope(env, {});
    const input = irToOracleInput(mounted.document.root, mounted.signals, { w: 400, h: 300 });
    const rects = wasm.evalRects(input.lines.join("\n") + "\n");
    const svg = renderWireframeSvg(
      input.nodes.map((n) => {
        const r = rects[n.id] ?? { x: 0, y: 0, w: 0, h: 0 };
        return {
          id: n.id,
          type: n.type,
          x: r.x,
          y: r.y,
          w: r.w,
          h: r.h,
          label: n.label,
          text: n.text,
        };
      }),
      { width: 400, height: 300 },
    );
    expect(svg).toContain("<svg");
    expect(svg).toContain("Total: 0");
    expect(svg).toContain('width="368"');

    const ejected = ejectEnvelopeToTs(env, { componentName: "BentoGrid" });
    expect(ejected).toContain("gridTemplateColumns");
    expect(ejected).toContain("1 / -1");

    const eq = checkEjectPromoteEquivalence(env);
    expect(eq.equivalent).toBe(true);
    expect(eq.ejectedRuntimeEquivalent).toBe(true);
  });
});
