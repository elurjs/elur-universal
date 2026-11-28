# Elur Universal — TCK and Conformance

> **Normative document** — part of the Elur Universal specification set together with [`ARCHITECTURE-SPEC.md`](ARCHITECTURE-SPEC.md).
> License: CC-BY-4.0 (document) + OWFa 1.0 (patents) — see `LICENSE-SPEC.md` at the repository root.
> This document contains **only** the conformance definition: levels, lanes, certification process and the honesty standard. Measured results, dates and per-platform scores are volatile evidence and live in [`EVIDENCE-AND-POSITIONING.md`](EVIDENCE-AND-POSITIONING.md).

## 1. What the TCK is

The Technology Compatibility Kit defines what *being Elur* means, in levels. A host — or any independent implementation of the contracts — declares the level it certifies. The TCK is part of the contract: every normative rule of the architecture specification (including the "findings that became contract" of its Appendix H) has at least one test that certifies it.

The TCK is exercised through lanes:

- **Session lane** (`tests/tck/entry.ts`): session states, queue and coalescing, envelope, errors, T4 of the wire — passes **without a host**. Inside a host it adds the host lane: declared identity (`engine`/`platform`/`bridgeAbi`), real frame, timers and commit ack.
- **Modules lane** (`src/native/tck.ts` + `tests/tck/modules.ts`): the host registry — negotiate, canonical errors, permissions, events and their gate, cancel, handles, epoch, echo of hostile strings, zero invalid payloads. This is the lane that certifies a host.
- **Platform lane** (T6): observes the applicator through the OS APIs; its harness is per-platform.
- **Semantics lane** (T4): vocabulary, materialization table and wire opcode 24 (JS side, inside the session lane); OS materialization is observed by the platform harness.

## 2. Conformance levels

- **T1 — Runtime**: signals/computed/effect/batch with identical semantics (engine parity).
- **T2 — Transport**: byte-exact encode/decode of the Display List at its ABI version (wire corpus).
- **T3 — Reconciler**: IR → identical ops, detach/destroy, keyed diff, transactional render.
- **T4 — Semantics**: `update-semantics` materialized per `SEMANTIC_PROPS`.
- **T5 — Modules**: handshake, commands, host objects, platform views, events by class, contract errors.
- **T6 — Platform**: IME/composition, back, lifecycle, OS a11y, scroll — requires a device.

## 3. The declared standard of proof (ADR-0172)

**A TCK that only the author's own hosts pass is a contract regression suite** — it proves the specification is self-consistent and that the shared backend does not break between platforms; it does not prove the specification is implementable by third parties.

Real conformance requires that someone other than the author implements a host **from the documents** (Appendices E, F and I of [`ARCHITECTURE-SPEC.md`](ARCHITECTURE-SPEC.md)) without reading `targets/`, runs:

```bash
bun cli/run-tck.mjs --host "<their host>" --report r.json
```

and publishes the report (current contract, declared runtime, per-lane checks, commit). **Until then, no host of the author may be called "certified" in any document of this specification set.**

Linux was the first host written over the explicit ABI (ADR-0158) and falsified the implementation recipe with measurable friction (ADRs 0160–0172), but it is the same author's work — regression evidence, not conformance.

## 4. What each lane certifies

- The **session lane** certifies the JS session and the engine — it passes without a host — and, only inside a host, its basic obligations (identity, frame, timers, ack).
- The **modules lane** certifies the host registry and marshaling fidelity.
- The **platform lane** (T6) observes the applicator through OS APIs and its harness is per-platform. The applicator's geometry is covered by the rect-parity lane (`[rect]`).

What the repository cannot close by itself: a real third party, change governance (RFC process), and the remaining exclusions (material signing keys, device farm).

## 5. Certification process for a third-party host

1. Implement the `ElurBridge` surface (Appendix I.1–I.4 of [`ARCHITECTURE-SPEC.md`](ARCHITECTURE-SPEC.md)), the Display List decoder (Appendix E — decoder if using `flushBinary`, or the `flushOps`/`flush` objects) and the module registry of Appendix F, plus the `elur.tck` contract module registered **only** for `elurTck*` bundles.
2. Make the host accept a bundle directory and the app bundle name, and dump `console.log` to its output.
3. Run `bun cli/run-tck.mjs --host "<command with {dir} and {name}>" --report report.json`. The runner regenerates the TCK bundles, rejects a runtime whose versions do not match the current contract, and writes the report: contract, declared runtime (engine, platform, `bridgeAbi`, capabilities), per-lane checks, commit and date.
4. Publish the report. **A host is conformant at the level its report demonstrates.**

## 6. Normative invariants of the TCK itself

- The runner validates contract versions before any lane runs: a runtime whose versions mismatch the current contract is rejected — the TCK never certifies a mixed-version session.
- No lane may skip a failing check silently: absence of a declared capability is a declared degradation (`warn` in the report), never a pass.
- The TCK bundles are regenerated by the runner from the contract sources — a stale checked-in bundle is never evidence.
- The report is data: contract versions, runtime identity, per-lane checks with ids, commit, date. Narrative is not conformance.

## 7. Relationship to the other documents

- [`ARCHITECTURE-SPEC.md`](ARCHITECTURE-SPEC.md) — the normative contracts this TCK exercises: IR (Appendix D), Display List (Appendix E), modules (Appendix F), CESM (Appendix G), contract findings (Appendix H), host ABI (Appendix I), SDUI (Appendix J).
- [`EVIDENCE-AND-POSITIONING.md`](EVIDENCE-AND-POSITIONING.md) — the volatile record of which lanes ran where, with dates and scores. Evidence is not conformance; this document defines conformance.

