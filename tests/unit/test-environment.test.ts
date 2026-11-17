// ADR-0197 — señales de entorno reactivas (viewport/windowInsets/
// reducedMotion). Los hosts las alimentan por los canales
// `__elur_viewport`/`__elur_insets`/`__elur_reduced_motion`; este test
// cubre el contrato de los setters y el breakpoint compartido.

import { describe, it, expect, beforeEach } from "vitest";
import {
    breakpointOfWidth,
    reducedMotion,
    setReducedMotion,
    setViewport,
    setWindowInsets,
    viewport,
    windowInsets,
} from "../../src/runtime/environment";

describe("environment — viewport/insets/reducedMotion (ADR-0197)", () => {
    beforeEach(() => {
        setViewport({ width: 390, height: 844, fontScale: 1 });
        setWindowInsets({
            top: 0, right: 0, bottom: 0, left: 0, imeBottom: 0,
        });
        setReducedMotion(false);
    });

    it("breakpointOfWidth sigue los cortes compact/medium/expanded", () => {
        expect(breakpointOfWidth(320)).toBe("compact");
        expect(breakpointOfWidth(599)).toBe("compact");
        expect(breakpointOfWidth(600)).toBe("medium");
        expect(breakpointOfWidth(839)).toBe("medium");
        expect(breakpointOfWidth(840)).toBe("expanded");
    });

    it("setViewport actualiza width/height/fontScale y deriva breakpoint", () => {
        setViewport({ width: 768, height: 1024, fontScale: 1.3 });
        expect(viewport.value).toMatchObject({
            width: 768, height: 1024, fontScale: 1.3,
            breakpoint: "medium",
        });
        setViewport({ width: 1280 });
        expect(viewport.value.width).toBe(1280);
        expect(viewport.value.height).toBe(1024);
        expect(viewport.value.breakpoint).toBe("expanded");
    });

    it("setViewport es idempotente (no reescribe el signal sin cambio)", () => {
        const before = viewport.value;
        setViewport({ width: 390, height: 844, fontScale: 1 });
        expect(viewport.value).toBe(before);
    });

    it("setWindowInsets mezcla campos y conserva los no enviados", () => {
        setWindowInsets({ top: 24, imeBottom: 300 });
        expect(windowInsets.value).toMatchObject({
            top: 24, right: 0, bottom: 0, left: 0, imeBottom: 300,
        });
        setWindowInsets({ bottom: 48 });
        expect(windowInsets.value.top).toBe(24);
        expect(windowInsets.value.bottom).toBe(48);
    });

    it("setReducedMotion normaliza a boolean", () => {
        setReducedMotion(true);
        expect(reducedMotion.value).toBe(true);
        setReducedMotion(false);
        expect(reducedMotion.value).toBe(false);
    });

});
