// Re-export del servicio HTTP universal promovido a src/native/http.ts.
import { declareHttpModule } from "../native/http";

export {
    HTTP_MAX_BODY,
    HTTP_MODULE,
    HTTP_TIMEOUT_MS,
    httpModuleDef,
    httpTransport,
    declareHttpModule,
    ElurBlob,
    ElurFile,
    ElurFormData,
    encodeMultipartFormData,
    ElurHeaders,
    ElurRequest,
    ElurResponse,
    universalFetch,
    setHttpBaseUrl,
    getHttpBaseUrl,
    setHttpAdapter,
    resolveHttpUrl,
    installFetchGlobals,
} from "../native/http";
export type {
    HttpRequest,
    HttpResponse,
    HeadersInitType,
    FetchRequestInit,
    FormDataEntryValue,
    ResponseInitDict,
} from "../native/http";

declareHttpModule();
