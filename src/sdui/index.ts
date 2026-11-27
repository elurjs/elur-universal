// src/sdui/index.ts — capa SDUI: envelope versionado, dialecto rico,
// lowering a IR estándar. ADR-0182. Todo DOM-free (corre en el engine).

export { SDUI_VERSION, mountEnvelope, validateEnvelope } from "./envelope";
export type {
    MountedSdui, SduiEnvelope, SduiError, SignerGrants, ValidateOpts,
} from "./envelope";
export { checkIntentManifest, checkSpecValue, manifestFromDefs } from "./manifest";
export type { SduiManifest } from "./manifest";
export {
    applyPlatformFallbacks, manifestDigest, profileFromRuntime,
    serveEnvelope,
} from "./gateway";
export type { ServeResult, SduiProfile } from "./gateway";
export { downlevelDocument } from "./downlevel";
export {
    a11yRules, irToOracleInput, layoutRules, parseOracleRects,
} from "./oracle";
export type { OracleInput, OracleNode, OracleRect } from "./oracle";
export {
    A2UI_WIRE_VERSION, a2uiSigPayload, canonicalJson, checkSigShape,
    checkTrustedSigner, sigPayload, verifyA2uiSignature,
    verifyEnvelopeSignature,
} from "./sign";
export type { SduiSig, SignedA2uiFrame, VerifyFn } from "./sign";
export {
    CRYPTO_MODULE, cryptoModuleDef, moduleVerifier, verifyEnvelopeViaModule,
} from "./cryptoModule";
export {
    evalExpr, validateExpr, collectRefs, EXPR_MAX_DEPTH, EXPR_MAX_NODES,
    EXPR_OPS, EXPR_SIGNATURES, fallbackFormatNumber,
} from "./expr";
export type { Expr, ExprFormatters, ExprRead } from "./expr";
export { lowerDocument } from "./lower";
export type { LoweredDoc, LowerCtx, RichEvent, RichNode, RichValue } from "./lower";
export {
    envelopeFresh, fetchAndMaterialize, fetchServed, materializeServed,
    SduiClientError, verifyA2uiFrames,
} from "./client";
export type { ServedResult, SduiPolicy, SduiTransport } from "./client";
export {
    createMemorySeqStore, kvSeqStore, wipeSeqStore,
} from "./seqStore";
export type { SeqKv, SeqStore } from "./seqStore";
export {
    HTTP_MAX_BODY, HTTP_MODULE, HTTP_TIMEOUT_MS, httpModuleDef,
    httpTransport,
} from "./httpModule";
export type { HttpRequest, HttpResponse } from "./httpModule";
export { runIntents } from "./intents";
export type { Intent, IntentContext } from "./intents";
export { diagnostic, hasErrors } from "./diagnostics";
export type {
    Diagnostic, DiagnosticClass, DiagnosticSeverity,
} from "./diagnostics";
export {
    isWorkletSrcLiteral, materializeWorklets, SDUI_WORKLET_MAX_SRC,
} from "./worklets";
export type { SduiWorkletSpec } from "./worklets";
export { materializeMachines, validateMachines } from "./machines";
export type { MachineInstance, SduiMachine, SduiTransition } from "./machines";
export {
    A2UI_BASIC_CATALOG, A2UI_BASIC_CATALOG_V1, A2UI_CATALOG_SPEC,
    A2UI_COMPONENTS, A2UI_ICON_NAMES, A2UI_VERSIONS,
    a2uiActions, a2uiSignalName, createA2uiRenderer,
} from "./a2ui";
export type {
    A2uiMessage, A2uiRenderer, A2uiRendererFunction, A2uiRendererOpts,
    A2uiSpec, A2uiSurfaceTheme,
} from "./a2ui";
export {
    createA2uiSurface, mountA2uiSurface,
} from "./a2uiSurface";
export type {
    A2uiMountHandle, A2uiSurfaceHandle, MountA2uiSurfaceOptions,
} from "./a2uiSurface";
// Lookup de la mitad consumidora de `doc.transitions` (ADR-0165) — en
// bundles multi-módulo el registry vive inlineado por unidad.
export { resolveTransitionSpec, getTransitionDef } from "../router/transitions";
