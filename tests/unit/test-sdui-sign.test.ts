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
    canonicalJson, checkSigShape, cryptoModuleDef, moduleVerifier,
    SDUI_VERSION, sigPayload,
    validateEnvelope, verifyEnvelopeSignature,
} from "../../src/sdui/index";
import type { SduiEnvelope, SduiSig } from "../../src/sdui/index";
import type { ModuleHandle } from "../../src/native/module";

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

    it("sigPayload excluye el campo sig", () => {
        const e = signEnv(env());
        expect(sigPayload(e)).not.toContain('"sig"');
        expect(sigPayload(e)).toBe(canonicalJson(env()));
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
});
