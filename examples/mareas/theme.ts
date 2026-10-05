// Sistema de diseño de Mareas: la carta náutica. Papel frío, tinta de
// fondo marino, azul de agua y un único acento magenta — en las cartas
// el magenta señala luces y avisos; aquí marca "ahora" y lo que importa.
// Contraste AA verificado para todo par texto/fondo en ambos modos.
import { signal, computed } from "@elurjs/core/signals";
import { FONT_TEXT, FONT_DATA } from "./fonts";

export type Mode = "day" | "night";
export const mode = signal<Mode>("day");

const PALETTE = {
    day: {
        paper: "#EEF5F6", surface: "#FFFFFF", ink: "#0A2A3B", sounding: "#4A6B7B",
        water: "#1F6F8B", shoal: "#CFE6EA", light: "#B0125F", rule: "#BDD3D9",
    },
    night: {
        paper: "#07161F", surface: "#0B202C", ink: "#D8EAF0", sounding: "#8FB0BD",
        water: "#4FB0CE", shoal: "#123848", light: "#FF5FAE", rule: "#1E3D4C",
    },
};

type Tone = keyof typeof PALETTE.day;
const tone = (k: Tone) => computed(() => PALETTE[mode.value][k]);

export const c = {
    paper: tone("paper"),
    surface: tone("surface"),
    ink: tone("ink"),
    sounding: tone("sounding"),
    water: tone("water"),
    shoal: tone("shoal"),
    light: tone("light"),
    rule: tone("rule"),
};

type Color = (typeof c)[Tone];

/** Escala tipográfica (cuarta justa sobre 16): 13 · 16 · 21 · 28 · 37 · 64. */
export const type = {
    hero: (color: Color = c.ink) => ({ fontFamily: FONT_TEXT, fontSize: 64, lineHeight: 1, color }),
    h1: (color: Color = c.ink) => ({ fontFamily: FONT_TEXT, fontSize: 37, lineHeight: 1.1, color }),
    h2: (color: Color = c.ink) => ({ fontFamily: FONT_TEXT, fontSize: 28, lineHeight: 1.15, color }),
    h3: (color: Color = c.ink) => ({ fontFamily: FONT_TEXT, fontSize: 21, lineHeight: 1.2, color }),
    body: (color: Color = c.ink) => ({ fontFamily: FONT_TEXT, fontSize: 16, lineHeight: 1.5, color }),
    note: (color: Color = c.sounding) => ({ fontFamily: FONT_TEXT, fontSize: 16, lineHeight: 1.45, fontStyle: "italic", color }),
    small: (color: Color = c.sounding) => ({ fontFamily: FONT_TEXT, fontSize: 13, lineHeight: 1.4, color }),
    data: (size = 21, color: Color = c.ink) => ({ fontFamily: FONT_DATA, fontSize: size, lineHeight: 1.2, color }),
};

export const space = { xs: 4, s: 8, m: 12, l: 16, xl: 24, xxl: 40 };

/** Fondo del `<body>` para el HTML servido (antes de hidratar). */
export const PAPER_DAY = PALETTE.day.paper;
export const LIGHT_DAY = PALETTE.day.light;
