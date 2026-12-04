// @vitest-environment node
// Firma del envelope SDUI (ADR-0182 §seguridad): canonicalJson
// determinista, sig como objeto {alg,key,sig}, verificación ed25519
// real vía node:crypto (el VerifyFn inyectable que usará el servidor;
// en embebidos va el comando de módulo host — misma interfaz).

import { describe, it, expect } from "vitest";
import {
    createPrivateKey, createPublicKey, generateKeyPairSync, sign as
        cryptoSign, verify as cryptoVerify,
} from "node:crypto";
import {
    canonicalJson, checkSigShape, CRYPTO_MODULE, cryptoModuleDef,
    moduleVerifier, SDUI_VERSION, SIG_DOMAINS, sigPayload,
    validateEnvelope, verifyEnvelopeSignature, verifyEnvelopeViaModule,
} from "../../src/sdui/index";
import type { SduiEnvelope, SduiSig } from "../../src/sdui/index";
import type { ModuleHandle } from "../../src/native/module";
import {
    negotiateWebModules, registerWebModule,
} from "../../src/native/webModule";

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const pubX = publicKey.export({ format: "jwk" }).x!;

const signEnv = (env: SduiEnvelope): SduiEnvelope => ({
    ...env,
    sig: {
        alg: "ed25519",
        key: pubX,
        sig: cryptoSign(
            null, Buffer.from(sigPayload(env), "utf8"), privateKey)
            .toString("base64url"),
    },
});

const verify = (expected: string) =>
    (payload: string, sig: SduiSig) => {
        if (sig.key !== expected) return false;
        return cryptoVerify(null, Buffer.from(payload, "utf8"),
            createPublicKey({
                key: { kty: "OKP", crv: "Ed25519", x: sig.key },
                format: "jwk",
            }),
            Buffer.from(sig.sig, "base64url"));
    };

const env = (): SduiEnvelope => ({
    sdui: SDUI_VERSION,
    signals: { on: true },
    doc: { root: { type: "text", text: "hola" } },
});

describe("sdui sign (ADR-0182 §seguridad)", () => {
    it("canonicalJson es estable e ignora orden de claves", () => {
        expect(canonicalJson({ b: 1, a: { d: 2, c: 3 } }))
            .toBe('{"a":{"c":3,"d":2},"b":1}');
        expect(canonicalJson([{ b: 1, a: 2 }])).toBe('[{"a":2,"b":1}]');
    });

    it("sigPayload excluye el campo sig y aplica domain separation en v2", () => {
        const e = signEnv(env());
        expect(sigPayload(e)).not.toContain('"sig"');
        expect(sigPayload(e)).toBe(SIG_DOMAINS.sduiEnvelopeV2 + canonicalJson(env()));
        const v1: SduiEnvelope = { ...env(), sdui: 1 };
        expect(sigPayload(v1)).toBe(canonicalJson(v1));
    });

    it("round-trip: firma + verifica", async () => {
        const e = signEnv(env());
        const r = await verifyEnvelopeSignature(e, verify(pubX));
        expect(r.ok).toBe(true);
        expect(r.diagnostics).toHaveLength(0);
    });

    it("documento alterado tras firmar → inválido", async () => {
        const e = signEnv(env());
        e.doc.root = { type: "text", text: "HACKED" };
        const r = await verifyEnvelopeSignature(e, verify(pubX));
        expect(r.ok).toBe(false);
        expect(r.diagnostics.some((d) => d.rule === "sdui.sig.invalid"))
            .toBe(true);
    });

    it("sin firma + requireSig → error en validate y en verify", async () => {
        const v = validateEnvelope(env(), { requireSig: true });
        expect(v.ok).toBe(false);
        expect(v.diagnostics.some((d) => d.rule === "sdui.sig.absent"))
            .toBe(true);
        const r = await verifyEnvelopeSignature(env(), verify(pubX));
        expect(r.ok).toBe(false);
    });

    it("sig.key distinta de la esperada → inválido", async () => {
        const e = signEnv(env());
        const r = await verifyEnvelopeSignature(
            e, verify("clave-diferente"));
        expect(r.ok).toBe(false);
    });

    it("sig malformado → error de shape, no throw", async () => {
        const bad = { ...env(), sig: "not-an-object" } as
            unknown as SduiEnvelope;
        const r = await verifyEnvelopeSignature(bad, verify(pubX));
        expect(r.ok).toBe(false);
        expect(r.diagnostics.some((d) => d.rule === "sdui.sig.shape"))
            .toBe(true);
    });

    it("checkSigShape: alg desconocido → error", () => {
        const e = {
            ...env(),
            sig: { alg: "rsa", key: "k", sig: "s" } as unknown as SduiSig,
        };
        const diags = checkSigShape(e, true);
        expect(diags.some((d) => d.rule === "sdui.sig.alg")).toBe(true);
    });

    it("VerifyFn que lanza → inválido, no throw", async () => {
        const e = signEnv(env());
        const r = await verifyEnvelopeSignature(e, () => {
            throw new Error("boom");
        });
        expect(r.ok).toBe(false);
    });

    it("moduleVerifier: VerifyFn sobre el comando host crypto.verify",
        async () => {
            const e = signEnv(env());
            // Handle stub — el contrato es invoke("verify",
            // {payload,sig,key}) → {ok}; la crypto real vive en el
            // host, aquí se verifica el cableado.
            let seen: Record<string, unknown> | undefined;
            const handle = {
                invoke: (_cmd: string, args?: Record<string, unknown>) => {
                    seen = args;
                    return Promise.resolve({ ok: true });
                },
            } as unknown as ModuleHandle;
            const v = moduleVerifier(handle);
            expect(v).not.toBeNull();
            const r = await verifyEnvelopeSignature(e, v!);
            expect(r.ok).toBe(true);
            expect(seen?.payload).toBe(sigPayload(e));
            expect(seen?.sig).toBe(e.sig!.sig);
            expect(seen?.key).toBe(e.sig!.key);
        });

    it("moduleVerifier: unavailable/invoke fallida → firma inválida",
        async () => {
            const e = signEnv(env());
            expect(moduleVerifier(
                {
                    status: "unavailable", reason: "capability",
                    name: "crypto"
                })).toBeNull();
            const bad = moduleVerifier({
                invoke: () => Promise.reject(new Error("host caído")),
            } as unknown as ModuleHandle);
            const r = await verifyEnvelopeSignature(e, bad!);
            expect(r.ok).toBe(false);
            const wrong = moduleVerifier({
                invoke: () => Promise.resolve({ ok: "yes" }),
            } as unknown as ModuleHandle);
            expect((await verifyEnvelopeSignature(e, wrong!)).ok)
                .toBe(false);
        });

    it("cryptoModuleDef: def válida y comando tipado", async () => {
        const { defineNativeModule } =
            await import("../../src/native/module");
        expect(() => defineNativeModule(cryptoModuleDef)).not.toThrow();
        expect(cryptoModuleDef.commands!.verify.input)
            .toEqual({ payload: "string", sig: "string", key: "string" });
        expect(cryptoModuleDef.commands!.verify.output)
            .toEqual({ ok: "boolean" });
    });

    it("importar la capa SDUI auto-declara crypto (ADR-0100)", async () => {
        const { mergeDeclaredModules } =
            await import("../../src/native/module");
        const merged = mergeDeclaredModules();
        expect(merged?.optional?.some((d) => d.name === CRYPTO_MODULE))
            .toBe(true);
    });

    it("verifyEnvelopeViaModule: sin negociación → fail-closed",
        async () => {
            const g = globalThis as {
                __elur_module_handles?: Record<string, unknown>;
            };
            delete g.__elur_module_handles;
            const r = await verifyEnvelopeViaModule(signEnv(env()));
            expect(r.ok).toBe(false);
            expect(r.diagnostics.some(
                (d) => d.rule === "sdui.sig.unavailable")).toBe(true);
        });

    it("verifyEnvelopeViaModule: negotiate → verify con crypto real",
        async () => {
            // Cadena completa: declareModule (import) → negotiate →
            // resolveModule ambient → moduleVerifier → comando host —
            // aquí el "host" es un WebModule con node:crypto real.
            registerWebModule({
                name: CRYPTO_MODULE,
                onCommand(_id, cmd, argsJson, reply) {
                    if (cmd !== "verify") {
                        return reply.err("unsupported", cmd);
                    }
                    const a = JSON.parse(argsJson) as {
                        payload: string; sig: string; key: string;
                    };
                    const ok = cryptoVerify(
                        null, Buffer.from(a.payload, "utf8"),
                        createPublicKey({
                            key: { kty: "OKP", crv: "Ed25519", x: a.key },
                            format: "jwk",
                        }),
                        Buffer.from(a.sig, "base64url"));
                    reply.ok(JSON.stringify({ ok }));
                },
            });
            const g = globalThis as {
                __elur_module_handles?: Record<string, unknown>;
            };
            delete g.__elur_module_handles;
            // platforms se redeclara para el test: el def real excluye
            // 'web' (la negociación filtra por h.platform) — aquí el
            // runtime "web" actúa de host nativo simulado.
            await negotiateWebModules({
                required: [
                    { ...cryptoModuleDef, platforms: ["web"] },
                ],
            });
            const e = signEnv(env());
            expect((await verifyEnvelopeViaModule(e)).ok).toBe(true);
            const tampered = signEnv(env());
            // Alterar un char del MEDIO — el último char base64url de
            // una firma de 64B (86 chars) solo cubre 2 bits útiles; un
            // flip ahí puede caer en padding y decodificar igual.
            const s = tampered.sig!.sig;
            const mid = s.length >> 1;
            tampered.sig = {
                ...tampered.sig!, sig:
                    s.slice(0, mid) + (s[mid] === "A" ? "B" : "A") +
                    s.slice(mid + 1)
            };
            expect((await verifyEnvelopeViaModule(tampered)).ok)
                .toBe(false);
        });
});
