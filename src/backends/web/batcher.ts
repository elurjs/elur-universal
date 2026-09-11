import { type DisplayOp, createIdMap } from "../../transport/format";

type OpHandler = (op: DisplayOp) => void;

export function createDisplayListBatcher(applyOps: OpHandler) {
    let currentOps: DisplayOp[] = [];
    let scheduled = false;
    let frameCount = 0;
    let destroyed = false;
    let rafId = 0;
    const idMap = createIdMap();

    function emit(op: DisplayOp) {
        if (destroyed) return;
        currentOps.push(op);
        if (!scheduled) {
            scheduled = true;
            rafId = requestAnimationFrame(flush);
        }
    }

    function flush() {
        if (destroyed) return;
        scheduled = false;
        frameCount++;

        // Coalescer: si hay dos update-text para el mismo id, solo queda el último
        const coalesced = coalesceOps(currentOps);
        currentOps = [];

        // Aplicar todas las ops del frame
        for (const op of coalesced) {
            applyOps(op);
        }
    }

    function destroy() {
        destroyed = true;
        if (rafId) cancelAnimationFrame(rafId);
        scheduled = false;
        currentOps = [];
    }

    function flushSync() {
        if (scheduled) {
            if (rafId) cancelAnimationFrame(rafId);
            flush();
        }
    }

    return { emit, getIdMap: () => idMap, destroy, flushSync };
}

/** Elimina ops redundantes: la última wins para el mismo (op, id).
 * Solo coalescea ops de update (update-text, update-style, update-props).
 * Las ops estructurales (create-node, insert-child, remove-child, etc.)
 * se preservan todas — no se pueden coalsear. */
function coalesceOps(ops: DisplayOp[]): DisplayOp[] {
    const map = new Map<string, DisplayOp>();
    const structural: DisplayOp[] = [];
    for (const op of ops) {
        // Ops estructurales: no se coalsean, se preservan en orden
        if (
            op.op === "create-node" ||
            op.op === "insert-child" ||
            op.op === "remove-child" ||
            op.op === "move-child" ||
            op.op === "delete-node" ||
            op.op === "attach-event" ||
            op.op === "detach-event" ||
            op.op === "layout" ||
            op.op === "create-platform-view" ||
            op.op === "update-platform-view-props" ||
            op.op === "set-platform-view-visible" ||
            op.op === "nav-push" ||
            op.op === "nav-pop" ||
            op.op === "nav-replace"
        ) {
            structural.push(op);
            continue;
        }
        // Ops de update: coalescear por (op, id)
        const key = `${op.op}:${(op as any).id}`;
        if (op.op === "update-props" || op.op === "update-style") {
            const existing = map.get(key);
            if (existing && existing.op === op.op) {
                // Merge de props/style
                (existing as any).style = { ...(existing as any).style, ...(op as any).style };
                (existing as any).changedProps = {
                    ...(existing as any).changedProps,
                    ...(op as any).changedProps,
                };
                continue;
            }
        }
        map.set(key, op);
    }
    // Concatenar estructurales + coalesced de update, preservando orden relativo
    return [...structural, ...Array.from(map.values())];
}