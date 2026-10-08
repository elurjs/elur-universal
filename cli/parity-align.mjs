// parity-align — realineación estructural de rects nativos a ids web
// para el carril --screens de visual-parity.
//
// En la pantalla inicial los ids coinciden solos (mismo mount, misma
// secuencia del reconciler). En deeplinks no: el SSR web renumera desde
// 1 en cada carga mientras el host nativo hace router.push sobre el
// stack ya montado — sus ids continúan la secuencia previa. Los árboles
// siguen siendo isomorfos: el emparejamiento es posicional DFS (ambos
// colectores emiten orden de documento) — raíz↔raíz y, recursivo,
// hijos i-ésimos.
//
// Caso especial — hojas absorbidas: un `button` nativo absorbe TODOS
// sus hijos como label propio (g_absorbedByButton en Linux,
// absorbedByButton en Android — nunca entran al árbol ni trazan rect).
// Los hijos web del botón se marcan `absorbed` y salen de la
// comparación: su geometría la cubre el rect del botón padre.
// Nodos nativos sin pareja reciben clave `nx<id>` — cuentan como
// solo-nativo sin colisionar con ids web.

/** Tipos web cuyos hijos no existen como nodos en el host nativo. */
export const LEAF_ABSORB = new Set(["button"]);

/**
 * @param {Record<string,{rect:number[],type?:string,parent:string|null}>} web
 * @param {Record<string,{rect:number[],parent:string|null}>} native
 * @returns {{web: object, native: object, absorbed: number}} mapas
 *   realineados (nativo reetiquetado a ids web) + nº de nodos web
 *   absorbidos por hojas nativas (fuera de la comparación).
 */
export function alignNativeToWeb(web, native) {
    const children = (map) => {
        const k = new Map();
        for (const [id, e] of Object.entries(map)) {
            if (e.parent === null) continue;
            const arr = k.get(e.parent) ?? [];
            arr.push(id);
            k.set(e.parent, arr);
        }
        return k;
    };
    const wk = children(web), nk = children(native);
    const remap = new Map(), absorbed = new Set();
    const pair = (wid, nid) => {
        remap.set(nid, wid);
        const wc = wk.get(wid) ?? [], nc = nk.get(nid) ?? [];
        if (LEAF_ABSORB.has(web[wid]?.type) && wc.length && !nc.length) {
            for (const c of wc) absorbed.add(c);
            return;
        }
        for (let i = 0; i < Math.min(wc.length, nc.length); i++) pair(wc[i], nc[i]);
    };
    const wroot = Object.keys(web).find((id) => web[id].parent === null);
    const nroot = Object.keys(native).find((id) => native[id].parent === null);
    if (wroot && nroot) pair(wroot, nroot);
    const out = {};
    for (const [nid, e] of Object.entries(native)) {
        const wid = remap.get(nid);
        out[wid ?? `nx${nid}`] = {
            ...e,
            parent: e.parent === null ? null : (remap.get(e.parent) ?? `nx${e.parent}`),
        };
    }
    const webOut = {};
    for (const [id, e] of Object.entries(web)) if (!absorbed.has(id)) webOut[id] = e;
    return { web: webOut, native: out, absorbed: absorbed.size };
}
