// Stacks tipográficos con la fuente registrada primero (ADR-0135):
// `elur.app.json` declara las caras DejaVu — web las sirve por
// @font-face en `/_elur/fonts/` y Android las carga de assets; sin el
// registro quedan los genéricos serif/monospace del sistema.
export const FONT_TEXT = '"Mareas Serif", "Iowan Old Style", "Palatino Linotype", Palatino, "Book Antiqua", Georgia, serif';
export const FONT_DATA = '"Mareas Mono", "SF Mono", ui-monospace, Menlo, Consolas, "Liberation Mono", monospace';
