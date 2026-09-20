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

/**
 * Coalescencia estable por barreras (R2.1/F13).
 *
 * Una op de update solo coalescea con otra anterior del mismo (op, id)
 * si ninguna barrera las separa. Barreras por id: create/delete,
 * insert/remove/move (tocan parentId+childId), attach/detach-event,
 * create-platform-view y un update-props que lleva `as` (cambia la
 * identidad del elemento — el aplicador hace replaceWith del tag, así
 * que un attach-event posterior no puede retroceder antes del swap).
 * Barrera global: nav-*, que reemplaza el árbol completo de la pantalla.
 *
 * El stream resultante produce el mismo árbol/valores que ejecutar las
 * ops una a una: dentro de cada segmento sin barreras, quedarse con el
 * último update es observacionalmente idéntico.
 */
function coalesceOps(ops: DisplayOp[]): DisplayOp[] {
    const result: DisplayOp[] = [];
    // "op:id" → índice en result de la op aún coalescible
    const pending = new Map<string, number>();
    // id → índice en result de la última barrera que lo toca
    const lastBarrier = new Map<number, number>();
    let globalBarrier = -1;

    const touch = (id: number) => lastBarrier.set(id, result.length - 1);

    for (const raw of ops) {
        // batch-update es un contenedor JS-side: sus ops participan del
        // orden del stream en su posición (recursivo — F12 anidado).
        const group = flattenBatch(raw);
        for (const op of group) {
            if (isUpdateOp(op)) {
                const id = op.id;
                // `as` cambia la identidad: no se mergea hacia atrás y
                // actúa de barrera para updates posteriores del mismo id.
                const identityChange = op.op === "update-props" &&
                    typeof op.changedProps["as"] === "string";
                const key = `${op.op}:${id}`;
                const prev = pending.get(key);
                const blocked = Math.max(lastBarrier.get(id) ?? -1, globalBarrier);
                if (!identityChange && prev !== undefined && prev > blocked) {
                    mergeUpdate(result[prev], op);
                    continue;
                }
                pending.set(key, result.length);
                result.push(op);
                if (identityChange) touch(id);
                continue;
            }

            // Op estructural — se preserva en su posición.
            result.push(op);
            switch (op.op) {
                case "nav-push":
                case "nav-pop":
                case "nav-replace":
                    globalBarrier = result.length - 1;
                    break;
                case "insert-child":
                case "remove-child":
                case "move-child":
                    touch(op.parentId);
                    touch(op.childId);
                    break;
                default:
                    // batch-update no llega aquí (flattenBatch), pero el
                    // tipo lo incluye — narrowing por presencia de id.
                    if ("id" in op && typeof op.id === "number") touch(op.id);
            }
        }
    }
    return result;
}

type UpdateOp = Extract<DisplayOp, { id: number }> & { op: string };

/** Ops de valor continuo: latest-wins o merge dentro del segmento. */
function isUpdateOp(op: DisplayOp): op is UpdateOp & { id: number } {
    return op.op === "update-text" ||
        op.op === "update-props" ||
        op.op === "update-style" ||
        op.op === "update-platform-view-props" ||
        op.op === "set-platform-view-visible" ||
        op.op === "layout";
}

/** Merge de la op `next` sobre `prev` (misma posición, mismo op+id). */
function mergeUpdate(prev: DisplayOp, next: DisplayOp): void {
    if (prev.op === "update-props" && next.op === "update-props") {
        prev.changedProps = { ...prev.changedProps, ...next.changedProps };
    } else if (prev.op === "update-style" && next.op === "update-style") {
        prev.style = { ...prev.style, ...next.style } as typeof prev.style;
    } else if (
        prev.op === "update-platform-view-props" &&
        next.op === "update-platform-view-props"
    ) {
        prev.changedProps = { ...prev.changedProps, ...next.changedProps };
    } else {
        // update-text / layout / set-platform-view-visible: latest-wins —
        // reemplazar los campos de la op previa conservando su posición.
        Object.assign(prev, next);
    }
}

function flattenBatch(op: DisplayOp): DisplayOp[] {
    if (op.op !== "batch-update") return [op];
    const out: DisplayOp[] = [];
    for (const inner of op.ops) out.push(...flattenBatch(inner));
    return out;
}