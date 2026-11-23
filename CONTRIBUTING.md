# Contributing to Elur Universal

Thanks for your interest. Elur Universal is an early-stage project
with a small core team — this document explains how to contribute so
your work lands cleanly.

## Ways to contribute

- **Bug reports** — use the *Bug report* issue template and include
  the package version, target platform and engine (QuickJS-ng /
  Hermes / DOM) when relevant.
- **Feature requests** — open a *Feature request* issue first if the
  change touches a public API or a contract (see below); design is
  agreed in the issue or an ADR before code is written.
- **Pull requests** — bug fixes, tests, docs and agreed features are
  welcome. For large refactors, open an issue first.
- **Third-party hosts** — if you are implementing a host from the
  architecture specification (your own applicator + `ElurBridge`),
  we especially want to hear from you: run
  `bun cli/run-tck.mjs --host "<cmd>" --report report.json` and share
  the conformance report (see `docs/adr/0172-conformidad-de-host-por-terceros.md`).

## Development setup

This repository is a Bun workspace. **Bun is required to develop the
framework itself** (npm fails on peer resolution here). Consumers of
the published packages only need Node.js 20+.

```bash
git clone https://github.com/elurjs/elur-universal-framework.git
cd elur-universal-framework
bun install

bun run typecheck      # tsc --noEmit
bun run test           # vitest — per file: bun run test -- tests/unit/test-x.test.ts
bun run test:parity    # parity + stress on real QuickJS-ng (needs qjs, see AGENTS.md)
bun cli/check-doc-sync.mjs --check
```

Do not run the full vitest suite unbounded — files that spawn real SSR
servers saturate the machine under parallelism. Run the file you
changed, or the suite with `--maxWorkers=2`.

Read `AGENTS.md` first: it defines the layering rules (`src/` vs
`src/backends/` vs `targets/` vs `native/` vs `cli/`), the embedded-JS
restrictions (DOM-free, no `TextEncoder`, no class fields…) and the
conventions every file follows.

## License and DCO

The project is licensed under the **Apache License 2.0** (`LICENSE`).
Per its clause 5, contributions are submitted under the same terms
unless stated otherwise.

We also require the **Developer Certificate of Origin (DCO) 1.1**:
sign off every commit with `git commit -s`, which adds a
`Signed-off-by: Your Name <email>` trailer certifying
<https://developercertificate.org/>:

```text
Developer's Certificate of Origin 1.1

By making a contribution to this project, I certify that:

(a) The contribution was created in whole or in part by me and I
    have the right to submit it under the open source license
    indicated in the file; or

(b) The contribution is based upon previous work that, to the best
    of my knowledge, is covered under an appropriate open source
    license and I have the right under that license to submit that
    work with modifications, whether created in whole or in part
    by me, under the same open source license (unless I am
    permitted to submit under a different license), as indicated
    in the file; or

(c) The contribution was provided directly to me by some other
    person who certified (a), (b) or (c) and I have not modified
    it.

(d) I understand and agree that this project and the contribution
    are public and that a record of the contribution (including all
    personal information I submit with it, including my sign-off) is
    maintained indefinitely and may be redistributed consistent with
    this project or the open source license(s) involved.
```

`Signed-off-by` belongs to the **human author**. Do not add trailers
from tools or agents (`Generated with …`, `Co-Authored-By: …`) —
commits must carry no tool watermarks.

## Contract changes need an ADR

The project's design decisions live in `docs/adr/` — ADRs are our
RFCs. If your change touches a contract, the ADR comes with (or
before) the code:

- IR schema, Display List ABI, wire codec, event vocabulary,
  NavState payload, module manifest, host ABI → **new ADR + version
  bump** of the corresponding constant (`IR_VERSION`,
  `DL_ABI_VERSION`, `NATIVE_ABI_VERSION`, `EVENT_CONTRACT`,
  `NAV_STATE_VERSION`, …).
- Any non-trivial design choice (what was picked, alternatives
  rejected and why) deserves an ADR even without a version bump.

## Testing requirements

Every feature or contract change ships with:

- A unit test in `tests/unit/` (vitest + jsdom).
- If the code is DOM-free (reconciler, router, transport, IR,
  modules): the same test in `tests/parity/` running under real
  QuickJS-ng (`bun run test:parity`).
- Measurements for performance claims: number + date + environment.
  A claim without measurement is a promise, not evidence.

## Style and conventions

- Source of truth is **TypeScript**; embedded engines consume the
  generated ES5/HBC output — never TS at runtime.
- Comments: JSDoc on public APIs, contracts (CONTRATO/ABI/ADR), and
  non-obvious invariants only. No decorative separators, no
  step-by-step narration, no provenance notes.
- Commit messages follow the existing style:
  `type(scope): short summary` — e.g. `feat(cli): …`,
  `fix(windows): …`, `docs(adr-0222): …` — optionally citing the
  relevant ADR.
- Generated files (`generated/`, `*.gen.ts`, `doc-data.json`,
  `packages/*/template|host|bin/`) are produced by the toolchain —
  never edit them by hand; regenerate with the corresponding
  `cli/gen-*.mjs` or `sync` script.
- `docs/benchmarks/raw/` is intentionally not versioned — keep raw
  evidence local, commit only the dated summaries
  (`docs/benchmarks/*.md`).

## Pull request checklist

Before opening the PR, make sure:

- `bun run typecheck`, `bun run test` (affected files) and
  `bun cli/check-doc-sync.mjs --check` are green.
- New behavior has tests; DOM-free code has a parity test.
- Contract changes include the ADR and the version bump.
- Every commit is signed off (`git commit -s`) and free of tool
  trailers.
- Docs that describe what you changed are updated in the same PR.

## Questions

Open an issue with the *Question* template, or check
`docs/INSTALACION-Y-DEV.md` and the ADR index in `docs/adr/README.md`
first — many design questions are already answered there.
