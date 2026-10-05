// Servidor SSR y Android: no-op. En Android los módulos los negocia
// mountApp (entry.ts); el web cliente resuelve `services.web.ts`.
export function startPlatformServices(): void { }
