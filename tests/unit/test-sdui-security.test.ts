// @vitest-environment node
// ADR-0185 — modelo de seguridad del envelope SDUI: rechazo por
// defecto (keyring, anti-replay), mínimo privilegio por firmante
// (grants), cuotas de worklet y allowlist de egreso http. Cada
// hueco cierra con un diagnóstico nombrado, no con silencio.

import { describe, it, expect } from "vitest";
import {
    checkTrustedSigner, fetchServed, materializeServed,
    mountEnvelope, SDUI_WORKLET_MAX_SRC, validateEnvelope,
} from "../../src/sdui/index";
import { materializeWorklets } from "../../src/sdui/worklets";
import { httpTransport } from "../../src/sdui/httpModule";
import type {
    SignerGrants, SduiEnvelope, SduiPolicy, SduiTransport,
} from "../../src/sdui/index";
import type { Diagnostic } from "../../src/sdui/diagnostics";

const env = (over: Partial<SduiEnvelope> = {}): SduiEnvelope => ({
    sdui: 1, ir: 10,
    doc: { root: { type: "column" } },
    ...over,
} as never);

const pressDo = (intent: unknown) => ({
    type: "button",
    events: { press: { do: [intent] } },
});

const rules = (ds: Diagnostic[]) => ds.map((d) => d.rule);

// Transporte en memoria que sirve el envelope dado por POST /serve.
const serving = (envelope: unknown): SduiTransport =>
    async () => ({
        status: 200,
        body: JSON.stringify({ mode: "live", envelope }),
    });

const PROFILE = { ir: 10, platform: "android" } as never;

// ─── Firma: keyring del cliente ───────────────────────────────────

describe("sdui security — keyring", () => {
    const sig = { alg: "ed25519", key: "k1", sig: "abc" } as never;

    it("key pineada en lista → limpio", () => {
        expect(checkTrustedSigner(sig, ["k1", "k2"])).toEqual([]);
    });

    it("key fuera de la lista → sdui.sig.untrusted", () => {
        const ds = checkTrustedSigner(sig, ["kX"]);
        expect(rules(ds)).toContain("sdui.sig.untrusted");
    });

    it("keyring por kid — kid ausente del anillo → untrusted", () => {
        const s = { alg: "ed25519", key: "k1", sig: "a", kid: "viejo" };
        const ds = checkTrustedSigner(s as never, { "srv-2026": "k1" });
        expect(rules(ds)).toContain("sdui.sig.untrusted");
    });

    it("kid resuelve a OTRA key → pin roto, untrusted", () => {
        const s = { alg: "ed25519", key: "kEvil", sig: "a", kid: "srv" };
        const ds = checkTrustedSigner(s as never, { srv: "k1" });
        expect(rules(ds)).toContain("sdui.sig.untrusted");
    });

    it("kid resuelve a la misma key → limpio (rotación con pin)", () => {
        const s = { alg: "ed25519", key: "k1", sig: "a", kid: "srv" };
        expect(checkTrustedSigner(s as never, { srv: "k1" })).toEqual([]);
    });

    it("sin kid, key debe estar entre los valores del anillo", () => {
        expect(checkTrustedSigner(sig, { srv: "k1" })).toEqual([]);
        expect(rules(checkTrustedSigner(sig, { srv: "kOtra" })))
            .toContain("sdui.sig.untrusted");
    });
});

// ─── Firma/anti-replay a nivel cliente (fetchServed) ─────────────

describe("sdui security — política de fetchServed", () => {
    const fetchEnv = (envelope: unknown, policy?: SduiPolicy,
        verify?: () => boolean) =>
        fetchServed({
            url: "https://gw", doc: "d", profile: PROFILE,
            transport: serving(envelope),
            verify, policy,
        });

    it("requireSig + envelope sin firma → sdui.sig.absent", async () => {
        await expect(fetchEnv(env(), { requireSig: true }))
            .rejects.toMatchObject({
                diagnostics: [expect.objectContaining({
                    rule: "sdui.sig.absent",
                })],
            });
    });

    it("trustedSigners declarado + sin firma → stripping rechazado",
        async () => {
            await expect(fetchEnv(env(), { trustedSigners: ["k1"] }))
                .rejects.toMatchObject({
                    diagnostics: [expect.objectContaining({
                        rule: "sdui.sig.absent",
                    })],
                });
        });

    it("firmado pero sin VerifyFn inyectado → sdui.sig.unavailable",
        async () => {
            const e = env({
                sig: { alg: "ed25519", key: "k1", sig: "x" } as never,
            });
            await expect(fetchEnv(e)).rejects.toMatchObject({
                diagnostics: [expect.objectContaining({
                    rule: "sdui.sig.unavailable",
                })],
            });
        });

    it("firma válida pero key fuera del anillo → sdui.sig.untrusted",
        async () => {
            const e = env({
                sig: { alg: "ed25519", key: "kMala", sig: "x" } as never,
            });
            await expect(fetchEnv(e,
                { trustedSigners: ["k1"] }, () => true))
                .rejects.toMatchObject({
                    diagnostics: [expect.objectContaining({
                        rule: "sdui.sig.untrusted",
                    })],
                });
        });

    it("firma inválida → sdui.sig.invalid", async () => {
        const e = env({
            sig: { alg: "ed25519", key: "k1", sig: "x" } as never,
        });
        await expect(fetchEnv(e, undefined, () => false))
            .rejects.toMatchObject({
                diagnostics: [expect.objectContaining({
                    rule: "sdui.sig.invalid",
                })],
            });
    });

    it("notAfter vencido → sdui.env.expired", async () => {
        const e = env({ notAfter: 1000 });
        await expect(fetchEnv(e, { nowMs: 1001 }))
            .rejects.toMatchObject({
                diagnostics: [expect.objectContaining({
                    rule: "sdui.env.expired",
                })],
            });
    });

    it("notAfter vigente → sirve", async () => {
        const e = env({ notAfter: 1000 });
        const r = await fetchEnv(e, { nowMs: 999 });
        expect(r.mode).toBe("live");
    });

    it("lastSeq activo sin seq → sdui.env.seq", async () => {
        await expect(fetchEnv(env(), { lastSeq: 7 }))
            .rejects.toMatchObject({
                diagnostics: [expect.objectContaining({
                    rule: "sdui.env.seq",
                })],
            });
    });

    it("seq <= lastSeq → sdui.env.rollback (re-envío rechazado)",
        async () => {
            await expect(fetchEnv(env({ seq: 7 }), { lastSeq: 7 }))
                .rejects.toMatchObject({
                    diagnostics: [expect.objectContaining({
                        rule: "sdui.env.rollback",
                    })],
                });
        });

    it("seq > lastSeq → sirve", async () => {
        const r = await fetchEnv(env({ seq: 8 }), { lastSeq: 7 });
        expect(r.mode).toBe("live");
    });

    it("mode:static bajo política de firma → downgrade rechazado",
        async () => {
            const t: SduiTransport = async () => ({
                status: 200,
                body: JSON.stringify({
                    mode: "static",
                    document: { irVersion: 10, root: { type: "column" } },
                }),
            });
            await expect(fetchServed({
                url: "https://gw", doc: "d", profile: PROFILE,
                transport: t, policy: { requireSig: true },
            })).rejects.toMatchObject({
                diagnostics: [expect.objectContaining({
                    rule: "sdui.sig.absent",
                })],
            });
        });
});

// ─── Grants por firmante (validateEnvelope / materializeServed) ────

describe("sdui security — grants", () => {
    it("module fuera de la concesión → sdui.grant.module", () => {
        const r = validateEnvelope(env({
            doc: { root: pressDo({ module: "audio.play" }) } as never,
        }), { grants: { modules: ["http.request"] } });
        expect(rules(r.diagnostics)).toContain("sdui.grant.module");
    });

    it("module con comodín mod.* concede el comando", () => {
        const r = validateEnvelope(env({
            doc: {
                root: pressDo({
                    module: "http.request",
                    args: { url: "https://api.x/d" }
                })
            } as never,
        }), { grants: { modules: ["http.*"], hosts: ["api.x"] } });
        expect(r.ok).toBe(true);
    });

    it("http.request a host no concedido → sdui.grant.hosts", () => {
        const r = validateEnvelope(env({
            doc: {
                root: pressDo({
                    module: "http.request",
                    args: { url: "https://evil.x/exfil" }
                })
            } as never,
        }), {
            grants: { modules: ["http.*"], hosts: ["api.x:443"] },
        });
        expect(rules(r.diagnostics)).toContain("sdui.grant.hosts");
    });

    it("http.request con url sin autoridad → sdui.grant.hosts", () => {
        const r = validateEnvelope(env({
            doc: {
                root: pressDo({
                    module: "http.request",
                    args: { url: "no-es-url" }
                })
            } as never,
        }), { grants: { modules: ["http.*"], hosts: ["api.x"] } });
        expect(rules(r.diagnostics)).toContain("sdui.grant.hosts");
    });

    it("emit fuera de la concesión → sdui.grant.emit", () => {
        const r = validateEnvelope(env({
            doc: { root: pressDo({ emit: "nuclear.launch" }) } as never,
        }), { grants: { emit: ["ui.guardar"] } });
        expect(rules(r.diagnostics)).toContain("sdui.grant.emit");
    });

    it("emit concedido → limpio", () => {
        const r = validateEnvelope(env({
            doc: { root: pressDo({ emit: "ui.guardar" }) } as never,
        }), { grants: { emit: ["ui.guardar"] } });
        expect(r.ok).toBe(true);
    });

    it("send a máquina no concedida → sdui.grant.send", () => {
        const r = validateEnvelope(env({
            doc: {
                machines: {
                    flujo: {
                        initial: "a", states: {
                            a: { on: { go: "b" } }, b: {}
                        }
                    }
                },
                root: pressDo({ send: { machine: "flujo", event: "go" } }),
            } as never,
        }), { grants: { send: ["otra"] } });
        expect(rules(r.diagnostics)).toContain("sdui.grant.send");
    });

    it("send concedido → limpio", () => {
        const r = validateEnvelope(env({
            doc: {
                machines: {
                    flujo: {
                        initial: "a", states: {
                            a: { on: { go: "b" } }, b: {}
                        }
                    }
                },
                root: pressDo({ send: { machine: "flujo", event: "go" } }),
            } as never,
        }), { grants: { send: ["flujo"] } });
        expect(r.ok).toBe(true);
    });

    it("nav fuera de prefijos concedidos → sdui.grant.nav", () => {
        const r = validateEnvelope(env({
            doc: { root: pressDo({ nav: "https://evil.x/phish" }) },
        } as never), { grants: { nav: ["/interna", "https://app.x"] } });
        expect(rules(r.diagnostics)).toContain("sdui.grant.nav");
    });

    it("nav por prefijo concedido → limpio", () => {
        const r = validateEnvelope(env({
            doc: { root: pressDo({ nav: { path: "https://app.x/p" } }) },
        } as never), { grants: { nav: ["https://app.x"] } });
        expect(r.ok).toBe(true);
    });

    it("política con grants y firmante sin entrada → sdui.grant.scope",
        () => {
            const res = {
                mode: "live" as const,
                envelope: env({
                    sig: {
                        alg: "ed25519", key: "k1", sig: "x",
                        kid: "srv"
                    } as never,
                }),
                diagnostics: [],
            };
            expect(() => materializeServed(res, {}, {},
                { grants: { otro: { emit: "*" } } }))
                .toThrowError(expect.objectContaining({
                    diagnostics: [expect.objectContaining({
                        rule: "sdui.grant.scope",
                    })],
                }));
        });
});

// ─── Validación de campos anti-replay (forma) ──────────────────────

describe("sdui security — campos temporales", () => {
    it("seq/noAfter no numéricos → sdui.env.shape", () => {
        expect(rules(validateEnvelope(env({ seq: 1.5 })).diagnostics))
            .toContain("sdui.env.shape");
        expect(rules(validateEnvelope(
            env({ notAfter: "mañana" } as never)).diagnostics))
            .toContain("sdui.env.shape");
        expect(rules(validateEnvelope(env({ seq: NaN })).diagnostics))
            .toContain("sdui.env.shape");
    });

    it("validateEnvelope también expira notAfter (nowMs inyectable)",
        () => {
            expect(rules(validateEnvelope(env({ notAfter: 100 }),
                { nowMs: 101 }).diagnostics))
                .toContain("sdui.env.expired");
            expect(validateEnvelope(env({ notAfter: 100 }),
                { nowMs: 100 }).ok).toBe(true);
        });
});

// ─── Cuotas de worklet ────────────────────────────────────────────

describe("sdui security — worklet quotas", () => {
    it("src que excede SDUI_WORKLET_MAX_SRC → sdui.worklet.size", () => {
        const r = validateEnvelope(env({
            doc: {
                root: { type: "column" },
                worklets: {
                    big: {
                        src: "x".repeat(
                            SDUI_WORKLET_MAX_SRC + 1)
                    }
                },
            } as never,
        }));
        expect(rules(r.diagnostics)).toContain("sdui.worklet.size");
        expect(r.ok).toBe(false);
    });

    it("src al límite exacto → pasa", () => {
        const pad = SDUI_WORKLET_MAX_SRC - "function(){}".length;
        const r = validateEnvelope(env({
            doc: {
                root: { type: "column" },
                worklets: {
                    ok: { src: `function(){/*${"x".repeat(pad - 4)}*/}` },
                },
            } as never,
        }));
        expect(r.ok).toBe(true);
    });

    it("IIFE o expresión con efectos → sdui.worklet.form (nunca evalúa)", () => {
        const r = validateEnvelope(env({
            doc: {
                root: { type: "column" },
                worklets: {
                    iife: { src: "(function(){ while(true){} })()" },
                    seq: { src: "function(){}; while(true){}" },
                    call: { src: "function(){}()" },
                },
            } as never,
        }));
        const rs = rules(r.diagnostics);
        expect(rs.filter((x) => x === "sdui.worklet.form").length).toBe(3);
        expect(r.ok).toBe(false);
        const { worklets } = materializeWorklets({
            iife: { src: "(function(){ while(true){} })()" },
        }, {});
        expect(worklets.iife).toBeUndefined();
    });

    it("formas literales aceptadas: function, async function, arrow", () => {
        const { worklets, diagnostics } = materializeWorklets({
            a: { src: "function(t){ return t }" },
            b: { src: "async function f(t, s){ return t }" },
            c: { src: "(t, s) => t" },
            d: { src: "t => t" },
        }, {});
        expect(diagnostics).toEqual([]);
        for (const k of ["a", "b", "c", "d"])
            expect(typeof worklets[k]?.fn).toBe("function");
    });

    it("el src materializado no ve fetch/require/globalThis", () => {
        const { worklets, diagnostics } = materializeWorklets({
            probe: {
                src: "function(){ return typeof fetch + '|' " +
                    "+ typeof require + '|' + typeof globalThis }"
            },
        }, {});
        expect(diagnostics).toEqual([]);
        expect((worklets.probe.fn as () => string)())
            .toBe("undefined|undefined|undefined");
    });

    it("worklet malformado o no-fn → diagnóstico, no excepción", () => {
        const { worklets, diagnostics } = materializeWorklets({
            bad: { src: "42" },
            vacio: { src: "" },
        }, {});
        expect(worklets.bad).toBeUndefined();
        expect(worklets.vacio).toBeUndefined();
        expect(diagnostics.length).toBe(2);
    });
});

// ─── Egreso http (transporte) ──────────────────────────────────────

describe("sdui security — http allowlist", () => {
    let invoked = 0;
    const fakeHandle = {
        invoke: async () => {
            invoked++;
            return { status: 200, body: "{}" };
        },
    };
    const req = (u: string) => ({ method: "GET", url: u });

    it("URL fuera de allowlist → sdui.http.host sin tocar el módulo",
        async () => {
            invoked = 0;
            const t = httpTransport(fakeHandle as never, {
                allowHosts: ["api.example.com"],
            })!;
            await expect(t(req("https://evil.example.com/doc")))
                .rejects.toThrow("sdui.http.host");
            expect(invoked).toBe(0);
        });

    it("URL permitida (host DNS en mayúsculas) → pasa al módulo",
        async () => {
            invoked = 0;
            const t = httpTransport(fakeHandle as never, {
                allowHosts: ["api.example.com"],
            })!;
            const r = await t(req("https://API.Example.Com/d"));
            expect(r.status).toBe(200);
            expect(invoked).toBe(1);
        });

    it("host:port exige entrada literal en la lista", async () => {
        const t = httpTransport(fakeHandle as never, {
            allowHosts: ["api.example.com:8443"],
        })!;
        await expect(t(req("https://api.example.com:8443/d")))
            .resolves.toMatchObject({ status: 200 });
        const t2 = httpTransport(fakeHandle as never, {
            allowHosts: ["api.example.com"],
        })!;
        await expect(t2(req("https://api.example.com:8443/d")))
            .rejects.toThrow("sdui.http.host");
    });

    it("URL sin autoridad parseable → sdui.http.url", async () => {
        const t = httpTransport(fakeHandle as never, {
            allowHosts: ["api.example.com"],
        })!;
        await expect(t(req("/relativa/sin-host")))
            .rejects.toThrow("sdui.http.url");
    });

    it("credenciales u@h no cuelan el host legitimado", async () => {
        const t = httpTransport(fakeHandle as never, {
            allowHosts: ["api.example.com"],
        })!;
        await expect(t(req("https://api.example.com@evil.x/d")))
            .rejects.toThrow("sdui.http.host");
    });

    it("sin allowlist no hay filtro (política del llamador)", async () => {
        const t = httpTransport(fakeHandle as never)!;
        const r = await t(req("https://cualquier.host/d"));
        expect(r.status).toBe(200);
    });
});

// ─── Montaje bajo política completa ────────────────────────────────

describe("sdui security — montaje bajo política", () => {
    it("envelope limpio con grants restrictivos monta", () => {
        const m = mountEnvelope(env({
            signals: { q: 0 },
            doc: {
                root: pressDo({
                    set: "q",
                    value: { lit: 1 }
                })
            } as never,
        }), {}, { grants: { modules: [], emit: [], send: [], nav: [] } });
        expect(m.document.root).toBeDefined();
    });

    it("intents sin concesión rompen el montaje con diagnósticos", () => {
        try {
            mountEnvelope(env({
                doc: { root: pressDo({ emit: "nope" }) } as never,
            }), {}, { grants: { emit: ["ui.ok"] } });
            expect.unreachable("debió lanzar");
        } catch (e) {
            expect(rules(
                (e as { diagnostics: Diagnostic[] }).diagnostics))
                .toContain("sdui.grant.emit");
        }
    });
});
