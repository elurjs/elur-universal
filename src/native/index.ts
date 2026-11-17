// Barrel DOM-free del subsistema nativo — entrada del bundle elurNative
// (gen:all) para tests de paridad. src/index.ts sigue exportando por
// archivo; este índice existe para el bundle, no para la API pública.
export * from "./module";
export * from "./pluginManifest";
export { platformView } from "./platformView";
export type { PlatformViewInit } from "./platformView";
export { parseSpecType, specTypeToString } from "./specType";
export type { SpecType, SpecPrimitive } from "./specType";
export {
    createModuleMock,
    generateKotlinModule,
    generateTsApi,
    specTypeToTs,
} from "./codegen";
export type { MockReply, ModuleMock } from "./codegen";
export {
    createWebModuleRuntime,
    registerWebModule,
    registeredWebModules,
    unregisterWebModule,
} from "./webModule";
export type { WebModule, WebModuleReply } from "./webModule";
export {
    createTckModuleImpl,
    runModuleTck,
    tckModuleDef,
    TCK_MODULE,
} from "./tck";
export type { TckCheck, TckReport } from "./tck";
export {
    HTTP_MAX_BODY,
    HTTP_MODULE,
    HTTP_TIMEOUT_MS,
    httpModuleDef,
    httpTransport,
    declareHttpModule,
    ElurHeaders,
    ElurRequest,
    ElurResponse,
    universalFetch,
    setHttpBaseUrl,
    getHttpBaseUrl,
    setHttpAdapter,
    resolveHttpUrl,
    installFetchGlobals,
} from "./http";
export type {
    HttpRequest,
    HttpResponse,
    HeadersInitType,
    FetchRequestInit,
    ResponseInitDict,
} from "./http";
