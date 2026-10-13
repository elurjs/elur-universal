// Combos de teclado del evento `shortcut` (ADR-0179) — DOM-free.
//
// CONTRATO. Forma canónica de un combo: modificadores en orden fijo
// `ctrl+alt+shift+meta+` seguidos de UNA tecla en vocabulario
// `KeyboardEvent.key` en minúsculas, con dos tokens reservados: `space`
// (" ") y `plus` ("+"). Ejemplos: "ctrl+s", "ctrl+shift+k", "escape",
// "alt+arrowleft", "f5". Con shift, la tecla es el carácter producido
// (shift+/ → "?" en un teclado US) — igual que `KeyboardEvent.key`.
//
// El autor escribe la prop `shortcut` en forma libre ("Mod+S", "Ctrl +
// Shift + K", "Esc"); el reconciler la normaliza y la entrega al backend
// en el payload del attach-event (`{"combo":…}`). El backend construye
// la misma forma desde su evento de tecla (comboOfKey en JS; espejo en
// C++/Kotlin) y compara strings — ningún host reimplementa el parser.
//
// `mod` = meta en plataformas Apple (iOS/macOS, navegador en Mac) y ctrl
// en el resto. Ámbito: ventana — el combo dispara mientras el nodo está
// montado, con independencia del foco; con varios bindings del mismo
// combo gana el último adjuntado (un diálogo montado encima tapa al de
// la pantalla). Teclas sin ctrl/alt/meta no disparan mientras el foco
// está en un campo de texto (escribir "a" no es un atajo); escape y
// f1–f24 sí.

const MOD_ORDER = ["ctrl", "alt", "shift", "meta"] as const;
type Mod = (typeof MOD_ORDER)[number];

const MOD_ALIASES: Record<string, Mod | "mod"> = {
    ctrl: "ctrl", control: "ctrl", ctl: "ctrl",
    alt: "alt", option: "alt", opt: "alt",
    shift: "shift",
    meta: "meta", cmd: "meta", command: "meta", super: "meta", win: "meta",
    mod: "mod",
};

const KEY_ALIASES: Record<string, string> = {
    esc: "escape", return: "enter", del: "delete", ins: "insert",
    up: "arrowup", down: "arrowdown", left: "arrowleft", right: "arrowright",
    pgup: "pageup", pgdn: "pagedown", spacebar: "space",
};

/** Token canónico de una tecla `KeyboardEvent.key`. */
export function keyToken(key: string): string {
    if (key === " ") return "space";
    if (key === "+") return "plus";
    const l = key.toLowerCase();
    return KEY_ALIASES[l] ?? l;
}

/**
 * Normaliza un combo de autor a la forma canónica. `apple` resuelve
 * `mod`. Devuelve null si no hay exactamente una tecla no-modificadora.
 */
export function normalizeCombo(combo: string, apple: boolean): string | null {
    if (typeof combo !== "string") return null;
    // "ctrl++" = ctrl + plus: el último "+" vacío tras otro "+" es la tecla.
    const raw = combo.trim().replace(/\+\s*\+$/, "+plus");
    const parts = raw.split("+").map((s) => s.trim()).filter((s) => s.length > 0);
    const mods = new Set<Mod>();
    let key: string | null = null;
    for (const p of parts) {
        const m = MOD_ALIASES[p.toLowerCase()];
        if (m !== undefined) {
            mods.add(m === "mod" ? (apple ? "meta" : "ctrl") : m);
            continue;
        }
        if (key !== null) return null;
        key = keyToken(p);
    }
    if (key === null) return null;
    let out = "";
    for (const m of MOD_ORDER) if (mods.has(m)) out += m + "+";
    return out + key;
}

export interface KeyLike {
    key: string;
    ctrl?: boolean; alt?: boolean; shift?: boolean; meta?: boolean;
}

/** Combo canónico de un evento de tecla (payload `key`, ADR-0159). */
export function comboOfKey(e: KeyLike): string {
    let out = "";
    if (e.ctrl) out += "ctrl+";
    if (e.alt) out += "alt+";
    if (e.shift) out += "shift+";
    if (e.meta) out += "meta+";
    return out + keyToken(e.key);
}

/** Teclas que disparan aunque el foco esté en un campo de texto. */
export function firesWhileEditing(combo: string): boolean {
    const parts = combo.split("+");
    const key = parts.pop() as string;
    if (parts.some((m) => m === "ctrl" || m === "alt" || m === "meta")) return true;
    return key === "escape" || /^f([1-9]|1\d|2[0-4])$/.test(key);
}

/** `mod` → meta en plataformas Apple. */
export function isApplePlatform(platform: string): boolean {
    if (platform === "ios" || platform === "macos") return true;
    const nav = (globalThis as { navigator?: { platform?: string } }).navigator;
    return platform === "web" && typeof nav?.platform === "string" &&
        /Mac|iPhone|iPad|iPod/.test(nav.platform);
}
