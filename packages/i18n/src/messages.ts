// src/i18n/messages.ts — MessageFormat-lite del perfil i18n (U20/ADR-0074)
//
// Subconjunto MessageFormat DOM-free con la misma salida en todos los
// motores (la interpolación no delega en Intl):
//   {name}                      — interpolación de parámetro (String(v))
//   {name, number[, style]}     — formatNumber del servicio
//   {name, date[, dateStyle]}   — formatDate del servicio
//   {name, plural, k{v} ... }   — selectores: =N exacto primero, luego
//                                 categoría CLDR; "#" dentro = n formateado
//   {name, select, k{v} ... }   — selector por clave literal + other{}
//   ''                          — apóstrofo literal
// Sin plural anidado ni offset en el perfil v1 — la gramática se
// extiende por ADR, no por acumulación.

import type { LocaleData } from "./data";
import { formatNumber, formatDate, selectPlural } from "./format";

export interface MsgFormat {
    number(v: number, style?: string): string;
    date(v: number, style?: string): string;
    plural(n: number): string;
}

type Tok =
    | { t: "text"; s: string }
    | { t: "arg"; name: string; kind: string; opt: string }
    | { t: "plural"; name: string; sel: Record<string, Tok[]> }
    | { t: "select"; name: string; sel: Record<string, Tok[]> }
    | { t: "hash" };

function parseInner(s: string, i: number): { toks: Tok[]; end: number } {
    const toks: Tok[] = [];
    let text = "";
    const flush = () => { if (text) { toks.push({ t: "text", s: text }); text = ""; } };
    while (i < s.length) {
        const ch = s[i];
        if (ch === "}") { flush(); return { toks, end: i }; }
        if (ch === "{") {
            flush();
            const close = s.indexOf("}", i);
            const nested = s.indexOf("{", i + 1);
            if (nested >= 0 && nested < close) {
                // plural/select: la cabecera termina en la última ',' antes
                // de la tabla — la primera clave vive dentro de la tabla.
                const headEnd = s.lastIndexOf(",", nested);
                const head = s.slice(i + 1, headEnd < 0 ? nested : headEnd)
                    .split(",").map((x) => x.trim());
                const name = head[0];
                const kind = head[1] ?? "";
                const sel: Record<string, Tok[]> = {};
                let j = headEnd < 0 ? nested : headEnd + 1;
                while (j < s.length && s[j] !== "}") {
                    let k = j;
                    while (k < s.length && s[k] !== "{") k++;
                    const key = s.slice(j, k).trim();
                    const inner = parseInner(s, k + 1);
                    sel[key] = inner.toks;
                    j = inner.end + 1;
                }
                toks.push({ t: kind === "select" ? "select" : "plural", name, sel });
                i = j + 1;
            } else {
                const head = s.slice(i + 1, close).split(",").map((x) => x.trim());
                toks.push({ t: "arg", name: head[0], kind: head[1] || "string", opt: head[2] ?? "" });
                i = close + 1;
            }
        } else if (ch === "'" && s[i + 1] === "'") {
            text += "'";
            i += 2;
        } else if (ch === "#") {
            flush();
            toks.push({ t: "hash" });
            i++;
        } else {
            text += ch;
            i++;
        }
    }
    flush();
    return { toks, end: i };
}

export function parseMessage(pattern: string): Tok[] {
    return parseInner(pattern, 0).toks;
}

function render(
    toks: Tok[], params: Record<string, unknown>, fmt: MsgFormat, ld: LocaleData,
): string {
    let out = "";
    for (const tok of toks) {
        switch (tok.t) {
            case "text": out += tok.s; break;
            case "hash": out += formatNumber(Number(params.__n ?? 0), ld); break;
            case "arg": {
                const v = params[tok.name];
                if (v === undefined || v === null) { out += "{" + tok.name + "}"; break; }
                if (tok.kind === "number") out += fmt.number(Number(v), tok.opt || undefined);
                else if (tok.kind === "date") out += fmt.date(Number(v), tok.opt || undefined);
                else out += String(v);
                break;
            }
            case "plural": {
                const n = Number(params[tok.name] ?? 0);
                const exact = tok.sel["=" + n];
                const cat = selectPlural(n, ld);
                const body = exact ?? tok.sel[cat] ?? tok.sel.other ?? [{ t: "text", s: "{" + tok.name + "}" } as Tok];
                out += render(body, { ...params, __n: n }, fmt, ld);
                break;
            }
            case "select": {
                const key = String(params[tok.name] ?? "");
                const body = tok.sel[key] ?? tok.sel.other ?? [{ t: "text", s: "{" + tok.name + "}" } as Tok];
                out += render(body, params, fmt, ld);
                break;
            }
        }
    }
    return out;
}

export function formatMessage(
    pattern: string, params: Record<string, unknown>, fmt: MsgFormat, ld: LocaleData,
): string {
    return render(parseMessage(pattern), params, fmt, ld);
}
