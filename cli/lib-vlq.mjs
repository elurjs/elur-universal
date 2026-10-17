// cli/lib-vlq.mjs — codec mínimo de source maps (spec v3): VLQ base64,
// decodificación del campo `mappings` y lookup de posición generada →
// posición original. Sin dependencias — la cadena de mapas del repo es
// plain v3 (Babel preset-env + hermesc -output-source-map); indexed
// maps con `sections` no se emiten y se rechazan explícito.

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const B64V = new Map([...B64].map((c, i) => [c, i]));

function decodeVlq(str, pos) {
    let result = 0, shift = 0, cont = true, i = pos;
    while (cont && i < str.length) {
        const v = B64V.get(str[i++]);
        if (v === undefined) throw new Error(`VLQ: char inválido '${str[i - 1]}' en ${i - 1}`);
        cont = (v & 32) !== 0;
        result += (v & 31) << shift;
        shift += 5;
    }
    const value = (result & 1) ? -(result >> 1) : result >> 1;
    return { value, pos: i };
}

/**
 * mappings → array por línea generada (0-based) de segmentos
 * {col, src, srcLine, srcCol, name?}. Segmentos sin mapping (1 campo)
 * devuelven src=-1 — lookup los ignora.
 */
export function decodeMappings(mappings) {
    const lines = [];
    let src = 0, srcLine = 0, srcCol = 0, name = 0;
    for (const line of mappings.split(";")) {
        const segs = [];
        let genCol = 0, pos = 0;
        while (pos < line.length) {
            let r = decodeVlq(line, pos); genCol += r.value; pos = r.pos;
            const seg = { col: genCol, src: -1, srcLine: -1, srcCol: -1, name: -1 };
            if (pos < line.length && line[pos] !== ",") {
                r = decodeVlq(line, pos); src += r.value; pos = r.pos;
                r = decodeVlq(line, pos); srcLine += r.value; pos = r.pos;
                r = decodeVlq(line, pos); srcCol += r.value; pos = r.pos;
                seg.src = src; seg.srcLine = srcLine; seg.srcCol = srcCol;
                if (pos < line.length && line[pos] !== ",") {
                    r = decodeVlq(line, pos); name += r.value; pos = r.pos;
                    seg.name = name;
                }
            }
            segs.push(seg);
            if (pos < line.length && line[pos] === ",") pos++;
        }
        lines.push(segs);
    }
    return lines;
}

/**
 * Lookup binario: último segmento con col ≤ colGen en la línea genLine
 * (1-based, convención de stacks). → {source, line, col, name} | null.
 */
export function lookup(map, genLine, genCol) {
    if (map.sections) throw new Error("indexed source maps (sections) no soportados");
    const lines = map._decoded ?? (map._decoded = decodeMappings(map.mappings));
    const segs = lines[genLine - 1];
    if (!segs) return null;
    let lo = 0, hi = segs.length - 1, pick = null;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (segs[mid].col <= genCol) { pick = segs[mid]; lo = mid + 1; }
        else hi = mid - 1;
    }
    if (!pick || pick.src < 0) return null;
    return {
        source: map.sources[pick.src],
        line: pick.srcLine + 1, // interno 0-based → convención 1-based
        col: pick.srcCol,
        name: pick.name >= 0 ? map.names?.[pick.name] : undefined,
    };
}

/** Carga un .map JSON a objeto listo para lookup(). */
export function loadMap(readFile, path) {
    const map = JSON.parse(readFile(path, "utf8"));
    if (map.version !== 3) throw new Error(`${path}: source map v${map.version} — se exige v3`);
    return map;
}
