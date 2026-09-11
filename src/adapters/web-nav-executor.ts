// ─────────────────────────────────────────────────────────────────────
// WebNavExecutor — Contrato B para SPA web
// ─────────────────────────────────────────────────────────────────────
// Aplicador puro de las ops nav-* al DOM.
// Degradacion: nav-push → insert + View Transition (si disponible).
// No decide rutas, no corre guards, no mantiene estado propio.

import type { NavExecutor, NavOp, ShellDef } from "../router/types";

export function createWebNavExecutor(container: HTMLElement): NavExecutor & {
    mountedShells: Map<string, HTMLElement>;
    navOps: NavOp[];
} {
    const mountedShells = new Map<string, HTMLElement>();
    const navOps: NavOp[] = [];

    function applyNav(op: NavOp): void {
        navOps.push(op);

        // Web degrada nav-* a transiciones CSS / View Transition API
        if (op.op === "nav-push") {
            // View Transition si esta disponible; sino, sin animacion
            if (typeof document !== "undefined" && (document as any).startViewTransition) {
                (document as any).startViewTransition(() => {
                    // El reconciler ya inserto el subarbol; solo animamos
                });
            }
        } else if (op.op === "nav-pop") {
            if (typeof document !== "undefined" && (document as any).startViewTransition) {
                (document as any).startViewTransition(() => {});
            }
        }
        // nav-replace: sin transicion especial en web
    }

    function mountShell(shell: ShellDef): void {
        if (mountedShells.has(shell.id)) return;

        const el = document.createElement("div");
        el.setAttribute("data-elur-shell", shell.id);
        el.setAttribute("data-elur-shell-kind", shell.kind);
        el.style.display = "flex";
        el.style.flexDirection = "column";
        el.style.flex = "1";

        if (shell.kind === "tabs" && shell.tabs) {
            // Tab bar minimal (semantico, no visual)
            const tabBar = document.createElement("nav");
            tabBar.setAttribute("data-elur-tabbar", shell.id);
            tabBar.style.display = "flex";
            tabBar.style.flexDirection = "row";

            for (const tab of shell.tabs) {
                const tabBtn = document.createElement("button");
                tabBtn.setAttribute("data-elur-tab", tab.id);
                tabBtn.textContent = tab.label;
                tabBar.appendChild(tabBtn);
            }

            el.appendChild(tabBar);

            // Contenedor de la pantalla activa
            const screenContainer = document.createElement("div");
            screenContainer.setAttribute("data-elur-screen-container", shell.id);
            screenContainer.style.flex = "1";
            el.appendChild(screenContainer);
        }

        container.appendChild(el);
        mountedShells.set(shell.id, el);
    }

    return { applyNav, mountShell, mountedShells, navOps };
}
