// packages/sdui-server/src/store.ts — interfaz Store pluggable (Memory / SQLite /
// Postgres / Redis) para @elurjs/sdui-server (ADR-0232).

import type {
    IsolatedActionForAgent, SduiEnvelope, SignedA2uiFrame, SignedEpochReset,
    SignedKeyset,
} from "../../../src/sdui/index";

export type StoredActionUser = {
    userId: string;
    tenantId?: string;
    roles?: string[];
    claims?: Record<string, unknown>;
};

export type StoredActionEntry = {
    ts: number;
    kind: string;
    popVerified: boolean;
    platform?: string;
    payload?: Record<string, unknown>;
    isolated?: IsolatedActionForAgent;
    user?: StoredActionUser;
};

export type StoredFrameRecord = {
    rev: number;
    frame: SignedA2uiFrame;
};

export type LiveSnapshotItem =
    | {
        rev: number;
        kind: "sdui";
        doc: string;
        envelope: SduiEnvelope;
        frameHash: string;
        updatedAt: number;
    }
    | {
        rev: number;
        kind: "a2ui";
        a2ui: number;
        surfaceId: string;
        append: boolean;
        messages: unknown[];
        snapshotMessages: unknown[];
        seq: number | null;
        frameHash: string;
        frame: SignedA2uiFrame;
        updatedAt: number;
    };

export type SduiServerStore = {
    getDoc(docId: string): Promise<SduiEnvelope | null>;
    setDoc(docId: string, env: SduiEnvelope): Promise<void>;
    getA2uiHistory(surfaceId: string): Promise<unknown[]>;
    setA2uiHistory(surfaceId: string, msgs: unknown[]): Promise<void>;
    getA2uiFrames(surfaceId: string): Promise<StoredFrameRecord[]>;
    setA2uiFrames(surfaceId: string, frames: StoredFrameRecord[]): Promise<void>;
    getA2uiLastHash(surfaceId: string): Promise<string | null>;
    setA2uiLastHash(surfaceId: string, hash: string | null): Promise<void>;
    getRev(): Promise<number>;
    setRev(rev: number): Promise<void>;
    getSeqFloor(): Promise<number>;
    setSeqFloor(seqFloor: number): Promise<void>;
    getLiveItem(): Promise<LiveSnapshotItem | null>;
    setLiveItem(item: LiveSnapshotItem | null): Promise<void>;
    pushAction(entry: StoredActionEntry): Promise<number>;
    listActions(clear: boolean): Promise<StoredActionEntry[]>;
    getKeyset(): Promise<SignedKeyset | null>;
    setKeyset(ks: SignedKeyset): Promise<void>;
    getLastEpochReset(): Promise<SignedEpochReset | null>;
    setLastEpochReset(reset: SignedEpochReset): Promise<void>;
    setSessionPubKey(sessionId: string, pubKey: string): Promise<void>;
    getSessionPubKey(sessionId: string): Promise<string | null>;
    getSessionActionSeq(sessionId: string): Promise<number | null>;
    setSessionActionSeq(sessionId: string, seq: number): Promise<void>;
    hasNonce(nonce: string): Promise<boolean>;
    recordNonce(nonce: string): Promise<void>;
    addKnownFrameHash(hash: string): Promise<void>;
    hasKnownFrameHash(hash: string): Promise<boolean>;
    knownFrameHashCount(): Promise<number>;
};

/** Almacén en memoria compatible con Cloudflare Workers, Deno, Bun y Node. */
export function createMemoryStore(): SduiServerStore {
    const docs = new Map<string, SduiEnvelope>();
    const a2uiHistory = new Map<string, unknown[]>();
    const a2uiFrames = new Map<string, StoredFrameRecord[]>();
    const a2uiLastHash = new Map<string, string | null>();
    const actions: StoredActionEntry[] = [];
    const sessions = new Map<string, string>();
    const sessionSeqs = new Map<string, number>();
    const nonces = new Set<string>();
    const frameHashes = new Set<string>();
    let rev = 0;
    let seqFloor = 1;
    let liveItem: LiveSnapshotItem | null = null;
    let keyset: SignedKeyset | null = null;
    let lastReset: SignedEpochReset | null = null;

    return {
        getDoc: async (id) => docs.get(id) ?? null,
        setDoc: async (id, env) => { docs.set(id, env); },
        getA2uiHistory: async (sid) => a2uiHistory.get(sid) ?? [],
        setA2uiHistory: async (sid, msgs) => { a2uiHistory.set(sid, msgs); },
        getA2uiFrames: async (sid) => a2uiFrames.get(sid) ?? [],
        setA2uiFrames: async (sid, fr) => { a2uiFrames.set(sid, fr); },
        getA2uiLastHash: async (sid) => a2uiLastHash.get(sid) ?? null,
        setA2uiLastHash: async (sid, h) => { a2uiLastHash.set(sid, h); },
        getRev: async () => rev,
        setRev: async (v) => { rev = v; },
        getSeqFloor: async () => seqFloor,
        setSeqFloor: async (v) => { seqFloor = v; },
        getLiveItem: async () => liveItem,
        setLiveItem: async (item) => { liveItem = item; },
        pushAction: async (entry) => {
            actions.push(entry);
            if (actions.length > 100) actions.shift();
            return actions.length;
        },
        listActions: async (clear) => {
            const copy = actions.slice();
            if (clear) actions.length = 0;
            return copy;
        },
        getKeyset: async () => keyset,
        setKeyset: async (ks) => { keyset = ks; },
        getLastEpochReset: async () => lastReset,
        setLastEpochReset: async (r) => { lastReset = r; },
        setSessionPubKey: async (sid, pk) => { sessions.set(sid, pk); },
        getSessionPubKey: async (sid) => sessions.get(sid) ?? null,
        getSessionActionSeq: async (sid) => sessionSeqs.get(sid) ?? null,
        setSessionActionSeq: async (sid, s) => { sessionSeqs.set(sid, s); },
        hasNonce: async (n) => nonces.has(n),
        recordNonce: async (n) => {
            nonces.add(n);
            if (nonces.size > 4000) nonces.clear();
        },
        addKnownFrameHash: async (h) => {
            frameHashes.add(h);
            if (frameHashes.size > 1000) frameHashes.clear();
        },
        hasKnownFrameHash: async (h) => frameHashes.has(h),
        knownFrameHashCount: async () => frameHashes.size,
    };
}
