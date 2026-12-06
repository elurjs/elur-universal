// packages/sdui-server/src/index.ts — SDK oficial de servidor SDUI/A2UI para
// TypeScript y JavaScript ESM (ADR-0230 / ADR-0232).

export {
    createSduiGateway, formatScopeKey, SDUI_GATEWAY_VERSION, toNodeHandler,
} from "./gateway";
export type {
    ActionHandler, ActionHandlerContext, SduiGateway, SduiGatewayConfig,
    SduiSessionScope, SduiUserPrincipal, UserAuthenticator,
} from "./gateway";
export {
    createJwtUserAuthenticator, signUserJwt, verifyUserJwt,
} from "./auth";
export type { JwtAuthOptions } from "./auth";
export { createMemoryStore } from "./store";
export type {
    LiveSnapshotItem, SduiServerStore, StoredActionEntry, StoredFrameRecord,
} from "./store";
export {
    createKmsSignerAdapter, createPemSigner, createWebCryptoSigner,
    createWebCryptoVerifier,
} from "./signers";
export {
    buildA2uiDataPatches, buildA2uiFrame, buildA2uiSurfaceMessages,
    buildSduiEnvelope,
} from "./builders";
export {
    createNodeHpkeProvider, generateX25519KeyPair,
} from "./hpke";
export type { X25519KeyPair } from "./hpke";
export {
    createKvBackedStore, createPostgresStore, createRedisStore,
    createSqliteStore, POSTGRES_SCHEMA_SQL,
} from "./stores";
export type {
    AsyncKvBackend, PostgresQueryable, PostgresSduiStore, RedisLike,
    SqliteSduiStore,
} from "./stores";
export {
    createAwsKmsSigner, createGcpKmsSigner, createVaultTransitSigner,
} from "./kms";
export type { AwsKmsClientLike, GcpKmsClientLike } from "./kms";
export {
    makeMcpImageBlock, renderWireframePng, renderWireframePngBase64,
} from "./previewPng";
export { createWasmOracle } from "../../../src/sdui/wasmOracle";
export type { OracleEvaluator } from "../../../src/sdui/wasmOracle";
