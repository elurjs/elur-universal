export type ServerTckCheck = {
    id: string;
    tier: string;
    ok: boolean;
    ms: number;
    error?: string;
};

export type ServerTckReport = {
    spec: string;
    adr: string;
    url: string;
    tier: string;
    timestamp: string;
    ok: boolean;
    passed: number;
    failed: number;
    checks: ServerTckCheck[];
};

export function runServerTck(opts: {
    url: string;
    tier?: "GW-T1" | "GW-T2" | "GW-T3";
    aud?: string;
    authToken?: string | null;
    keyFile?: string;
    keyPem?: string;
    kid?: string;
    publishKeyPem?: string;
    publishKid?: string;
    verifyTools?: boolean;
}): Promise<ServerTckReport>;
