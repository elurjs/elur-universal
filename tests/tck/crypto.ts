// tests/tck/crypto.ts — carril crypto.verify on-device (ADR-0182 §firma).
// Corre verifyEnvelopeSignature contra el binding NATIVO del host
// (ElurCryptoModule.kt / elur_crypto_module.cpp) a través del ModuleRuntime
// real — el VerifyFn inyectable resuelto por moduleVerifier.
//   bun cli/gen-bundle.mjs tests/tck/crypto.ts generated/elurSduiCrypto.js
//   adb push generated/elurSduiCrypto.js /data/local/tmp/
//   am start -e appAsset elurSduiCrypto.js -e engine quickjs|hermes
// Oracle: stdout/logcat — `[tck] <nombre> PASS|FAIL` + TCK-END.
// Los vectores son una firma ed25519 real (node:crypto) del payload
// canónico del envelope — reproducible: `elur sdui sign` regenera.

import { createEmbeddedHost } from "../../src/backends/native";
import {
    cryptoModuleDef, moduleVerifier, verifyEnvelopeViaModule,
    CRYPTO_MODULE,
} from "../../src/sdui/cryptoModule";
import { verifyEnvelopeSignature } from "../../src/sdui/sign";
import { resolveModule } from "../../src/native/module";
import type { ModuleHandle, ModuleEntry } from "../../src/native/module";
import type { SduiEnvelope } from "../../src/sdui/envelope";

// Vectores — node:crypto ed25519 sobre el payload canónico del
// envelope de abajo (payload = canonicalJson(env − sig)).
const KEY_X = "nQx01AzZcJdIjc3woM6YUu6LyUSvrqVBpCD4dyFGSBs";
const SIG = "QEROBTWL7DRcE_yiQg7_0TbD2Qb9WSaPB1ih2eRz3306Dod17cC9ufU7gyJtJOTpXGHmZ0V_zuT3B62mKDUGDA";
const PAYLOAD = "{\"doc\":{\"root\":{\"children\":[{\"text\":\"hola\",\"type\":\"text\"}],\"type\":\"column\"}},\"sdui\":1,\"signals\":{\"perm\":true}}";

function envelope(withSig: boolean): SduiEnvelope {
    const env: SduiEnvelope = {
        sdui: 1,
        doc: {
            root: { type: "column", children: [{ type: "text", text: "hola" }] },
        },
        signals: { perm: true },
    };
    if (withSig) env.sig = { alg: "ed25519", key: KEY_X, sig: SIG };
    return env;
}

function isHandle(e: ModuleEntry | null | undefined): e is ModuleHandle {
    return !!e && typeof (e as ModuleHandle).invoke === "function";
}

const checks: { name: string; ok: boolean; detail?: string }[] = [];
function check(name: string, ok: boolean, detail?: string): void {
    checks.push({ name, ok, detail });
}

const host = createEmbeddedHost({});

async function run(): Promise<void> {
    const neg = await host.modules.negotiate({ required: [cryptoModuleDef] });
    const entry = neg.handles[CRYPTO_MODULE];
    // La presencia del módulo está gobernada por capacidad (isSupported
    // en Android prueba la ruta Ed25519 real — un Conscrypt sin EdDSA
    // no lo lista aunque el SDK sea ≥33). Ambas ramas son contrato:
    // presente ⇒ verifica; ausente ⇒ fail-closed verificable.
    check("negotiate: crypto responde (presente o unavailable tipado)",
        isHandle(entry) ||
        (entry?.status === "unavailable" && entry.name === CRYPTO_MODULE),
        entry && !isHandle(entry) ? entry.reason : undefined);

    const ambient = resolveModule(CRYPTO_MODULE);
    check("ambient: resolveModule('crypto') → misma entrada negociada",
        isHandle(ambient) === isHandle(entry));

    const verify = moduleVerifier(entry);
    check("moduleVerifier → VerifyFn sii handle",
        (typeof verify === "function") === isHandle(entry));

    if (isHandle(entry)) {
        const direct = await entry.invoke("verify", {
            payload: PAYLOAD, sig: SIG, key: KEY_X,
        }) as { ok?: unknown };
        check("invoke directo verify → ok:true", direct?.ok === true,
            JSON.stringify(direct));
    }

    if (verify) {
        const good = await verifyEnvelopeSignature(envelope(true), verify);
        check("envelope firmado verifica (nativo)", good.ok,
            good.diagnostics.map((d) => d.rule).join(","));

        const badSig = envelope(true);
        badSig.sig = { alg: "ed25519", key: KEY_X, sig: "D" + SIG.slice(1) };
        const r1 = await verifyEnvelopeSignature(badSig, verify);
        check("sig alterada → sdui.sig.invalid",
            !r1.ok && r1.diagnostics.some((d) => d.rule === "sdui.sig.invalid"));

        const badKey = envelope(true);
        badKey.sig = { alg: "ed25519", key: "A" + KEY_X.slice(1), sig: SIG };
        const r2 = await verifyEnvelopeSignature(badKey, verify);
        check("clave distinta → sdui.sig.invalid", !r2.ok);

        const badDoc = envelope(true);
        const kids = (badDoc.doc.root as { children?: { text?: string }[] }).children;
        if (kids && kids[0]) kids[0].text = "alterado";
        const r3 = await verifyEnvelopeSignature(badDoc, verify);
        check("payload alterado → sdui.sig.invalid", !r3.ok);
    } else {
        // Rama sin capacidad: la firma requerida NO puede pasar — el
        // carril verifica el cierre completo, no solo el sentinel.
        const via = await verifyEnvelopeViaModule(envelope(true));
        check("sin binding → verifyEnvelopeViaModule fail-closed",
            !via.ok && via.diagnostics.some(
                (d) => d.rule === "sdui.sig.unavailable"),
            via.diagnostics.map((d) => d.rule).join(","));
    }
}

run().then(() => {
    let failed = 0;
    for (const c of checks) {
        if (!c.ok) failed++;
        console.log(`[tck] ${c.name} ${c.ok ? "PASS" : "FAIL"}` +
            (c.detail ? " — " + c.detail : ""));
    }
    console.log(`[tck] TCK-END passed=${checks.length - failed} failed=${failed}`);
});
