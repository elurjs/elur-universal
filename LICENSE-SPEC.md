# Specification license — Elur Universal

This document defines the terms under which the **specification** of
Elur Universal is published. It is separate from the license of the
**code**, which is Apache-2.0 (`LICENSE`).

## 0. What the specification is

The specification of Elur Universal is the document set in [`spec/`](spec/):

- [`spec/ARCHITECTURE-SPEC.md`](spec/ARCHITECTURE-SPEC.md) — normative
  architecture and contracts (IR, Display List, modules, CESM, host ABI,
  SDUI).
- [`spec/TCK-CONFORMANCE.md`](spec/TCK-CONFORMANCE.md) — normative
  conformance definition (levels T1–T6, certification process).
- [`spec/EVIDENCE-AND-POSITIONING.md`](spec/EVIDENCE-AND-POSITIONING.md) —
  informative companion: measured evidence, support matrix, comparison,
  risks and the ADR registry.

This document set is the successive version —published by the owner— of
the specification identified in the signed OWFa 1.0 agreement as «Elur
Universal — Documento Maestro de Arquitectura, version 5.9 (y versiones
sucesivas publicadas por el titular)»: the single-document Spanish master
(versions 5.9 through 6.1) was restructured by the owner into this
three-document English set, which carries the same normative content
forward. The OWFa coverage of section 2 therefore applies to this set.

## 1. Copyright over the specification

The specification is published under **Creative Commons Attribution 4.0
International (CC-BY-4.0)**:
<https://creativecommons.org/licenses/by/4.0/legalcode>

You may copy it, redistribute it, translate it and adapt it —including
for commercial purposes— as long as you provide attribution: «Elur
Universal — architecture specification — Deiver Vasquez».

## 2. Patents and implementation: OWFa 1.0

Copying the text is not enough for whoever implements a host: a
guarantee is needed that the author of the specification will not
assert patents against implementers. The owner has **adopted the Open
Web Foundation Agreement 1.0 (OWFa 1.0)** for this specification:

- `OWFA-1.0-Elur-Universal.md` — the signed agreement with the
  specification identified.
- Canonical text of the agreement:
  <https://www.openwebfoundation.org/the-agreements/the-owf-1-0-agreements-granted-claims/owfa-1-0>

What it grants, in substance: a perpetual, royalty-free copyright
license to **implement** the specification; an irrevocable non-assert
of the owner's patent claims reading on the specification
("Granted Claims"), with the customary retaliation clause; and a RAND
licensing commitment for those claims.

## 3. Trademark

"Elur" is not part of the license of the specification or the code:
its use is governed by `TRADEMARKS.md` — in particular, claiming to be
"Elur compatible" requires a public green `run-tck` report.
