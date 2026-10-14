// src/sdui/diagnostics.ts — diagnósticos estructurados del dialecto SDUI.
// ADR-0182 — forma única compartida por el validador, el lowering y el
// CLI; `class` decide quién repara (agente, gateway o política).

export type DiagnosticClass =
    | "schema"        // forma del envelope/AST/nodos
    | "capability"    // prop/nodo/intent fuera del perfil declarado
    | "layout"        // oráculo de rects (desborde, solapes, táctil)
    | "a11y"          // oráculo de accesibilidad
    | "parity"        // divergencia entre backends
    | "intent-auth";  // intent fuera de manifiesto / no autorizado

export type DiagnosticSeverity = "error" | "warn" | "info";

export type Diagnostic = {
    rule: string;                               // código estable, p.ej. "sdui.expr.depth"
    class: DiagnosticClass;
    severity: DiagnosticSeverity;
    nodeId?: string;                            // IRNode.id del origen
    message: string;
    expected?: string;
    actual?: string;
    profile?: string;
    hint?: string;                              // reparación accionable
};

export function diagnostic(
    rule: string,
    cls: DiagnosticClass,
    severity: DiagnosticSeverity,
    message: string,
    extra?: Omit<Diagnostic, "rule" | "class" | "severity" | "message">,
): Diagnostic {
    return { rule, class: cls, severity, message, ...extra };
}

export function hasErrors(diags: readonly Diagnostic[]): boolean {
    return diags.some((d) => d.severity === "error");
}
