// ADR-0101: el resolver de plataforma prefiere `services.web.ts` en el
// bundle web — allí se registran las variantes DOM de los módulos
// ambientes. En SSR y Android no hay nada que registrar: el import
// declara (ADR-0134) y el mount negocia.
export { };
