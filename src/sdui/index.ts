// src/sdui/index.ts — capa SDUI: envelope versionado, dialecto rico,
// lowering a IR estándar. ADR-0182. Todo DOM-free (corre en el engine).

export {
    isSupportedSduiVersion, mountEnvelope, SDUI_LEGACY_VERSION,
    SDUI_SUPPORTED_VERSIONS, SDUI_VERSION, validateEnvelope,
} from "./envelope";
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
    a11yRules, computeDesignScore, contrastRatio, designRules,
    estimateTextWidth, irToOracleInput, layoutRules, parseOracleRects,
    runExtendedOracleChecks, safeAreaRules,
} from "./oracle";
export type {
    ExtendedOracleChecks, OracleInput, OracleInputOptions, OracleNode, OracleRect,
} from "./oracle";
export { createWasmOracle } from "./wasmOracle";
export type { OracleEvaluator, WasmOracleExports } from "./wasmOracle";
export { compileSduiSchema } from "./schemaCompiler";
export type { SchemaCompileOpts, SchemaFormat } from "./schemaCompiler";
export {
    CATALOG_SIG_DOMAIN, catalogManifestSigPayload, createCatalogRegistry,
    defineCatalogComponent, verifyCatalogManifest,
} from "./customCatalog";
export type {
    CatalogComponentSchema, CatalogPropSpec, CatalogRegistry,
    CustomComponentRenderer, RegisteredCatalogComponent, SignedCatalogManifest,
} from "./customCatalog";
export {
    compareBehavior, deriveInteractiveProbes, diffEnvelopes,
    renderWireframeSvg, simulateEnvelope,
} from "./feedback";
export type {
    BehaviorChange, BehavioralComparison, EnvelopeDiff,
    SimulatedEvent, SimulationResult, WireframeNode,
} from "./feedback";
export {
    createSurfaceHost, createSurfaceSlot,
} from "./surfaceSlot";
export type {
    SurfaceHost, SurfaceSlotConfig, SurfaceSlotHandle, SurfaceSlotStatus,
} from "./surfaceSlot";
export {
    createProgressiveFramer, skeletonComponent,
} from "./streaming";
export type {
    ProgressiveFramer, ProgressiveFramerOpts, SkeletonSpec,
} from "./streaming";
export {
    createActionOutbox, createSduiCacheStore,
} from "./offlineCache";
export type {
    ActionOutbox, CachedEntry, SduiCacheStore,
} from "./offlineCache";
export {
    computeBackoffMs, createRealtimeClient, REALTIME_MODULE, realtimeModuleDef,
} from "./realtimeModule";
export type {
    RealtimeClientHandle, RealtimeClientOpts,
} from "./realtimeModule";
export {
    auditCheckpointSigPayload, createTransparencyLog, hpkeAadForEnvelope,
    merkleLeafHash, merkleNodeHash, openSensitivePayload, sealSensitivePayload,
    verifyHybridSignature, verifyMerkleProof,
} from "./securityAdvanced";
export type {
    HpkeCipherSuite, HpkeProvider, HpkeSealedPayload, MerkleAuditStep,
    MerkleInclusionProof, PqcVerifyFn, SignedAuditCheckpoint,
    TransparencyEntry, TransparencyLog,
} from "./securityAdvanced";
export {
    checkEjectPromoteEquivalence, ejectA2uiToTs, ejectEnvelopeToTs,
    promoteUiSourceToEnvelope,
} from "./codegen";
export type { EjectOpts, EquivalenceOpts, EquivalenceResult, PromoteResult } from "./codegen";
export { elurExpr, elurMachine } from "./codegenRuntime";
export type {
    ElurMachineRuntimeCtx, ElurMachineSignal, ElurMachineSpec, ElurMachineTransition,
} from "./codegenRuntime";
export {
    buildA2aAgentCard, createAguiAdapter, verifyA2aAgentCardSupport,
} from "./interop";
export type { A2aAgentCard, AguiAdapter, AguiEvent } from "./interop";
export {
    createChildTraceparent, createSduiTelemetry, formatTraceparent,
    parseTraceparent,
} from "./telemetry";
export type {
    ActiveTelemetrySpan, ParsedTraceparent, SduiMetricsSnapshot, SduiTelemetry,
    TelemetrySpanRecord,
} from "./telemetry";
export {
    A2UI_WIRE_LEGACY_VERSION, A2UI_WIRE_SUPPORTED_VERSIONS, A2UI_WIRE_VERSION,
    a2uiFrameHash, a2uiSigPayload, a2uiSnapshotHash, canonicalJson,
    checkSigShape, checkTrustedSigner, envelopeHash,
    isSupportedA2uiWireVersion, SIG_DOMAINS, sigPayload,
    verifyA2uiSignature, verifyEnvelopeSignature,
} from "./sign";
export type {
    SduiSig, SduiSigAlg, SigDomain, SignedA2uiFrame, VerifyFn,
} from "./sign";
export { compareUtf16, jcsStringify } from "./jcs";
export {
    base64UrlDecode, base64UrlEncode, sha256Base64Url, sha256Bytes,
    sha256Hex, utf8Decode, utf8Encode,
} from "./hash";
export {
    CBOR_MEDIA_TYPE, CborTag, COSE_ALG_EDDSA, COSE_HDR_PUBKEY,
    COSE_SIGN1_TAG, cborDecode, cborEncode, coseSign1SigStructure,
    coseSign1ToBeSigned, decodeCoseSign1, encodeCoseSign1,
} from "./cbor";
export type { DecodedCoseSign1 } from "./cbor";
export {
    delegationSigPayload, intersectGrants, keysetSigPayload,
    verifySignedKeyset, verifyTrustChain,
} from "./trust";
export type {
    DelegationToken, KeysetEntry, KeysetRole, SignedKeyset,
    TrustPolicy, TrustVerifyResult,
} from "./trust";
export {
    applySignedEpochReset, epochResetSigPayload, verifySignedEpochReset,
} from "./epochReset";
export type {
    EpochSeqState, EpochSeqStore, SignedEpochReset,
} from "./epochReset";
export {
    ACTION_DEFAULT_MAX_SKEW_MS, actionSigPayload, isolateUntrustedActionData,
    verifySignedAction,
} from "./actionAuth";
export type {
    IsolatedActionForAgent, SignedClientAction,
} from "./actionAuth";
export {
    buildRfc9421SignatureBase, computeContentDigest,
    parseRfc9421SignatureInput, signA2uiFrameWith, signEnvelopeWith,
    signRfc9421Request, verifyRfc9421Request,
} from "./signer";
export type {
    ParsedRfc9421Input, Rfc9421RequestMeta, SduiSigner,
} from "./signer";
export {
    CRYPTO_MODULE, cryptoModuleDef, moduleDeviceSigner, moduleVerifier,
    verifyEnvelopeViaModule,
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
export type {
    ServedResult, SduiPolicy, SduiTransport, VerifiedA2uiBatch,
} from "./client";
export {
    createMemoryEpochSeqStore, createMemorySeqStore, kvEpochSeqStore,
    kvSeqStore, wipeSeqStore,
} from "./seqStore";
export type { SeqKv, SeqStore } from "./seqStore";
export {
    HTTP_MAX_BODY, HTTP_MODULE, HTTP_TIMEOUT_MS, httpModuleDef,
    httpTransport,
} from "./httpModule";
export type { HttpRequest, HttpResponse } from "./httpModule";
export { runIntents } from "./intents";
export type { Intent, IntentContext } from "./intents";
export {
    evaluatePermissionRequirement,
    getPermissionEvaluator,
    normalizePermissionRequirement,
    registerPermissionEvaluator,
    STANDARD_PERMISSIONS,
} from "./permissions";
export type {
    PermissionActionKind,
    PermissionEvaluationResult,
    PermissionEvaluator,
    PermissionIntentSpec,
    PermissionName,
    PermissionRequirement,
    PermissionStatus,
    StandardPermissionName,
} from "./permissions";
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
    A2uiDesignAdapter, A2uiDesignAdapterContext, A2uiMessage,
    A2uiMutationSpec, A2uiMutationStatus, A2uiRenderer,
    A2uiRendererFunction, A2uiRendererOpts, A2uiSpec, A2uiSurfaceTheme,
} from "./a2ui";
export {
    createA2uiSurface, mountA2uiSurface,
} from "./a2uiSurface";
export type {
    A2uiEphemeralState, A2uiMountHandle, A2uiMutationState,
    A2uiSurfaceHandle, MountA2uiSurfaceOptions,
} from "./a2uiSurface";
// Lookup de la mitad consumidora de `doc.transitions` (ADR-0165) — en
// bundles multi-módulo el registry vive inlineado por unidad.
export { resolveTransitionSpec, getTransitionDef } from "../router/transitions";
