// Variante web del barrel (ADR-0101): el resolver elige este archivo
// sobre index.ts en bundles --platform web — importar el paquete ya
// registra su implementación web vía registerWebModule. En nativo no
// existe sibling: el import del paquete solo auto-declara el def.
// "./index.js" con extensión explícita = literal, sin re-sustitución
// (si no, el resolver encontraría este mismo archivo otra vez).
import "./web";
export * from "./index.js";
