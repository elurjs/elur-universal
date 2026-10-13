// easing.ts — curvas de easing normativas (ADR-0175). DOM-free.
//
// CONTRATO: los nombres resuelven a la cubic-bezier exacta de CSS
// Easing Level 1 (§2.1) — la misma que aplica el navegador en web —
// más `spring`, curva propia de Elur (ADR-0165). Cada evaluador
// normativo (este módulo, `animEase` del host Linux,
// `navInterpolator` del host Android) implementa la MISMA función:
// resolver x→y de la bezier paramétrica, no una aproximación
// polinómica. Divergir aquí desincroniza la interpolación entre
// plataformas a igual progreso.

export type EaseCurve = [number, number, number, number];

export const EASE_CURVES: Record<string, EaseCurve> = {
    linear: [0, 0, 1, 1],
    ease: [0.25, 0.1, 0.25, 1],
    "ease-in": [0.42, 0, 1, 1],
    "ease-out": [0, 0, 0.58, 1],
    "ease-in-out": [0.42, 0, 0.58, 1],
    // Curva Elur (ADR-0165): overshoot moderado — idéntica a la que
    // emite el backend web como cubic-bezier literal.
    spring: [0.34, 1.56, 0.64, 1],
};

// Resolución x→y de la bezier de control points (x1,y1)(x2,y2):
// Newton-Raphson sobre el parámetro u con fallback de bisección —
// el algoritmo de la spec WAAPI; x(u) es monótono para x1,x2∈[0,1].
export function cubicBezierY(
    x1: number, y1: number, x2: number, y2: number, x: number,
): number {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    const ax = 3 * x1 - 3 * x2 + 1;
    const bx = 3 * x2 - 6 * x1;
    const cx = 3 * x1;
    const ay = 3 * y1 - 3 * y2 + 1;
    const by = 3 * y2 - 6 * y1;
    const cy = 3 * y1;
    const sx = (u: number) => ((ax * u + bx) * u + cx) * u;
    const sy = (u: number) => ((ay * u + by) * u + cy) * u;
    let u = x;
    for (let i = 0; i < 8; i++) {
        const err = sx(u) - x;
        if (err > -1e-6 && err < 1e-6) return sy(u);
        const d = (3 * ax * u + 2 * bx) * u + cx;
        if (d > -1e-6 && d < 1e-6) break;
        u -= err / d;
    }
    let lo = 0, hi = 1;
    u = x;
    for (let i = 0; i < 24; i++) {
        const err = sx(u) - x;
        if (err > -1e-7 && err < 1e-7) break;
        if (err < 0) lo = u;
        else hi = u;
        u = (lo + hi) / 2;
    }
    return sy(u);
}

const CURVE_RE = /^cubic-bezier\(\s*([-\d.eE]+)\s*,\s*([-\d.eE]+)\s*,\s*([-\d.eE]+)\s*,\s*([-\d.eE]+)\s*\)$/;

/** spec: nombre normativo o literal "cubic-bezier(a,b,c,d)".
 *  Ausente/desconocido → "ease-out" (default del runner histórico). */
export function easingFn(spec?: string): (t: number) => number {
    let curve = spec ? EASE_CURVES[spec] : undefined;
    if (!curve && spec) {
        const m = CURVE_RE.exec(spec);
        if (m) curve = [+m[1], +m[2], +m[3], +m[4]];
    }
    const c = curve ?? EASE_CURVES["ease-out"];
    if (c[0] === 0 && c[1] === 0 && c[2] === 1 && c[3] === 1)
        return (t) => t;
    return (t) => cubicBezierY(c[0], c[1], c[2], c[3], t);
}
