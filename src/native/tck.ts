// Carril TCK-módulos — spec §18, ADR-0095 (NATIVE_ABI_VERSION vigente).
// El contrato ejecutable que certifica un host como *module-capable*
// (§17 regla D-I): la misma lista de checks corre contra cualquier
// ModuleRuntime — el host embebido real (ElurBridge + registry del host
// + impl de `elur.tck`: ElurTckModule.kt en Android,
// elur_tck_module.cpp en Linux) o el runtime web local
// (createWebModuleRuntime + createTckModuleImpl). Es el carril que
// certifica al HOST: sin un registry conforme no pasa del negotiate.
// DOM-free.
//
// Piezas:
//   tckModuleDef          — def canónico "elur.tck": ejercita todas las
//                           primitivas del contrato (commands, eventos
//                           discrete+continuous, host objects,
//                           permission.request, cancel cooperativo).
//   createTckModuleImpl() — impl JS conforme (WebModule) de referencia.
//   runModuleTck(rt)      — harness: negocia el módulo y verifica el
//                           checklist; devuelve TckReport (nunca lanza:
//                           un host roto es un report failed, no un
//                           crash del TCK).
//
// Invariante de orden que el host garantiza (§11.2): un evento emitido
// DURANTE onCommand se postea al hilo JS antes que la reply del
// comando — por eso `await invoke("emitTick")` basta para observar la
// entrega sin timers (los engines embebidos no exponen setTimeout).

import { NATIVE_ABI_VERSION } from "./manifest";
import type { ModuleEntry, ModuleHandle, ModuleHello, ModuleRuntime } from "./module";
import type { WebModule, WebModuleReply } from "./webModule";
import { defineNativeModule } from "./module";

export const TCK_MODULE = "elur.tck";

/** Def canónico del módulo de contrato — la misma declaración vale en
 *  el test JS, en `elur.plugin.json` y en ElurTckModule.kt del host. */
export const tckModuleDef = defineNativeModule({
    name: TCK_MODULE,
    abiVersion: NATIVE_ABI_VERSION,
    version: "1.0.0",
    capabilities: ["elur.tck", "elur.shared-memory", "elur.binary-codec"],
    /** ADR-0106 — consumidor real del codec binario: en un host que
     *  anuncie "binaryCodec" los commands viajan por el ring `tck.bin`
     *  (args + reply <region>/out); sin él caen a JSON — la misma lista
     *  de checks certifica ambos carriles. */
    sharedMemory: {
        "tck.bin": { byteLength: "number", mode: "'ring'" },
    },
    binaryCodec: { region: "tck.bin", byteLength: 8192 },
    permissions: [{
        id: "tck-perm",
        required: false,
        android: "android.permission.POST_NOTIFICATIONS",
        web: "notifications",
    }],
    commands: {
        echo: {
            input: { msg: "string" },
            output: { pong: "string" },
            threading: "any",
        },
        /** Nunca responde por sí mismo — el test lo cancela; el host
         *  ejercita onCancel cooperativo + la cola worker. */
        slow: {
            input: {},
            output: {},
            threading: "worker",
        },
        /** Responde err con el `code` pedido — verifica propagación del
         *  vocabulario canónico por el wire. */
        fail: {
            input: { code: "string?" },
            output: {},
        },
        /** El impl emite el evento `tick` {v} y responde {} — el TCK no
         *  puede disparar producers host-side sin comando. */
        emitTick: { input: { v: "number" }, output: {} },
        /** Ídem para `frame` (continuous — el host coalescea por key). */
        emitFrame: { input: { v: "number" }, output: {} },
    },
    events: {
        tick: { class: "discrete" },
        frame: { class: "continuous" },
    },
    hostObjects: {
        probe: {
            props: { n: "number" },
            methods: {
                bump: { input: {}, output: { n: "number" } },
            },
        },
    },
});

/** Impl JS conforme del módulo de contrato — referencia portable que
 *  corre como WebModule en tests/parity y en createWebModuleRuntime.
 *  Es el espejo semántico de ElurTckModule.kt: mismo wire, mismos
 *  errores, mismo ciclo de vida de handles. */
export function createTckModuleImpl(): WebModule & { probeCount(): number } {
    let emit: ((event: string, dataJson: string) => void) | null = null;
    let seq = 0;
    let n = 0;
    const live: Record<string, boolean> = {};
    /** callId → reply de `slow` — esperan cancel (cooperativo). */
    const pendings: Record<number, WebModuleReply> = {};

    function replySlow(callId: number, code: string, msg: string): void {
        const r = pendings[callId];
        if (r) {
            delete pendings[callId];
            r.err(code, msg);
        }
    }

    return {
        name: TCK_MODULE,
        probeCount() {
            let c = 0;
            for (const k in live) if (live[k]) c++;
            return c;
        },
        attach(e) { emit = e; },
        onSessionEnd() {
            n = 0;
            for (const k in live) delete live[k];
            for (const id in pendings) replySlow(+id, "session_reset", "fin de epoch");
        },
        onCancel(callId) { replySlow(callId, "cancelled", "tck cancel"); },
        requestPermission(id, reply) {
            reply.ok(JSON.stringify({ granted: id === "tck-perm" }));
        },
        onCommand(callId, command, argsJson, reply) {
            const args = (argsJson ? JSON.parse(argsJson) : {}) as
                Record<string, unknown>;
            if (command === "echo") {
                reply.ok(JSON.stringify({ pong: args.msg }));
            } else if (command === "slow") {
                pendings[callId] = reply;
            } else if (command === "fail") {
                reply.err(
                    typeof args.code === "string" ? args.code : "internal",
                    "tck fail",
                );
            } else if (command === "emitTick") {
                emit?.("tick", JSON.stringify({ v: args.v }));
                reply.ok("{}");
            } else if (command === "emitFrame") {
                emit?.("frame", JSON.stringify({ v: args.v }));
                reply.ok("{}");
            } else if (command === "probe/create") {
                const id = "h-" + (++seq);
                live[id] = true;
                reply.ok(JSON.stringify({ handleId: id, n }));
            } else if (command === "probe/bump") {
                const hid = args.handleId;
                if (typeof hid !== "string" || !live[hid]) {
                    reply.err("unavailable", "handle_invalid");
                    return;
                }
                reply.ok(JSON.stringify({ n: ++n }));
            } else if (command === "release") {
                delete live[args.handleId as string];
                reply.ok("{}");
            } else {
                reply.err("unknown_command", command);
            }
        },
    };
}

// ── Harness ──────────────────────────────────────────────────────────

export type TckCheck = { name: string; ok: boolean; detail?: string };

export type TckReport = {
    /** true = el host pasa el carril completo → module-capable. */
    ok: boolean;
    passed: number;
    failed: number;
    checks: TckCheck[];
    /** Descriptor del handshake — null si el host no respondió ctl. */
    hello: ModuleHello | null;
};

function isHandle(e: ModuleEntry | null | undefined): e is ModuleHandle {
    return !!e && typeof (e as ModuleHandle).invoke === "function";
}

function errCode(e: unknown): string {
    const c = (e as { code?: unknown })?.code;
    return typeof c === "string" ? c : "?";
}

/** Rechaza con `{code:"timeout"}` si `p` no resuelve en `ms` — solo
 *  donde el runtime tenga timers (sin ellos devuelve `p` tal cual). */
function withDeadline<T>(p: Promise<T>, ms: number): Promise<T> {
    const g = globalThis as {
        setTimeout?: (f: () => void, ms: number) => unknown;
        clearTimeout?: (t: unknown) => void;
    };
    if (typeof g.setTimeout !== "function") return p;
    return new Promise<T>((resolve, reject) => {
        const t = g.setTimeout!(() => reject({ code: "timeout" }), ms);
        p.then(
            (v) => { g.clearTimeout?.(t); resolve(v); },
            (e) => { g.clearTimeout?.(t); reject(e); },
        );
    });
}

/**
 * Corre el checklist de conformidad §18 contra el runtime dado.
 * Requiere que el host bajo prueba tenga `elur.tck` registrado
 * (ElurTckModule en Android, createTckModuleImpl como WebModule, o la
 * impl de la plataforma a certificar).
 */
export async function runModuleTck(rt: ModuleRuntime): Promise<TckReport> {
    const checks: TckCheck[] = [];
    const check = (name: string, ok: boolean, detail?: string) => {
        checks.push({ name, ok, detail });
    };

    // §8.3 — negociación: required presente → handle; optional fantasma
    // → sentinel. El ghost def reutiliza el canónico con otro nombre;
    // codec/región se retiran — no pertenecen a la probe de ausencia.
    const ghost = {
        ...tckModuleDef,
        name: "elur.tck.ghost",
        capabilities: ["elur.tck.ghost"],
        sharedMemory: undefined,
        binaryCodec: undefined,
    };
    const neg = await rt.negotiate({
        required: [tckModuleDef],
        optional: [ghost],
    });
    const entry = neg.handles[TCK_MODULE];
    check("negotiate: required elur.tck presente", neg.ok && isHandle(entry));
    check(
        "negotiate: optional ausente → sentinel unavailable",
        !isHandle(neg.handles["elur.tck.ghost"]) &&
        neg.handles["elur.tck.ghost"]?.status === "unavailable",
    );
    if (!isHandle(entry)) {
        return reportOf(checks, neg.hello);
    }
    const h = entry;

    // Commands — request/response por el wire.
    try {
        const r = await h.invoke("echo", { msg: "tck" }) as { pong?: unknown };
        check("echo round-trip", r?.pong === "tck");
    } catch (e) {
        check("echo round-trip", false, errCode(e));
    }
    // ADR-0106 — si el host anuncia "binaryCodec" el def lo declara y el
    // invoke anterior DEBE haber viajado por el ring: la traza del call
    // graba el marker {$bin,len} como args. Sin la primitiva el canal fue
    // JSON y no hay nada que verificar (el check no se emite).
    if (neg.hello && neg.hello.primitives.indexOf("binaryCodec") >= 0) {
        let binWire = false;
        for (const e of rt.trace().last(64)) {
            if (e.dir === "call" && e.module === TCK_MODULE &&
                e.name === "echo" && typeof e.args === "string" &&
                e.args.indexOf("\"$bin\"") >= 0) {
                binWire = true;
            }
        }
        check("codec binario: echo viajó por {$bin} marker", binWire);
    }
    // Fidelidad de strings a través del host, ida y vuelta por el
    // marshaling real (JNI en Android, JSON del registry en Linux):
    // astral, combinante, CJK, RTL, NUL embebido, controles y escapes
    // JSON. Un host que no escapa controles en la reply emite JSON
    // inválido — el backend lo descarta y el invoke no resuelve: el
    // deadline lo convierte en FAIL en vez de colgar el TCK. Surrogates
    // sueltos quedan fuera: UTF-8 no los representa.
    const HOSTILE = "emoji \u{1F3A8} · CJK 中文テスト · e\u0301 · مرحبا · " +
        "\"q\" \\b/ \t\r\n \u0000\u0001\u001f \u2028\u2029";
    try {
        const r = await withDeadline(
            h.invoke("echo", { msg: HOSTILE }), 3000) as { pong?: unknown };
        check(
            "echo: string hostil intacto tras el host",
            r?.pong === HOSTILE,
            typeof r?.pong === "string"
                ? `len ${r.pong.length}/${HOSTILE.length}`
                : typeof r?.pong,
        );
    } catch (e) {
        check("echo: string hostil intacto tras el host", false, errCode(e));
    }
    try {
        await h.invoke("no-existe");
        check("comando no declarado → unknown_command", false);
    } catch (e) {
        check(
            "comando no declarado → unknown_command",
            errCode(e) === "unknown_command",
        );
    }
    try {
        await h.invoke("fail", { code: "unavailable" });
        check("fail → código canónico propaga", false);
    } catch (e) {
        check("fail → código canónico propaga", errCode(e) === "unavailable");
    }

    // permission.request — comando estándar §10.2 (ABI v5).
    try {
        const g = await h.requestPermission("tck-perm");
        check("permission.request → granted boolean", typeof g === "boolean");
    } catch (e) {
        check("permission.request → granted boolean", false, errCode(e));
    }
    try {
        await h.requestPermission("ghost");
        check("permission.request id ajeno → unknown_command", false);
    } catch (e) {
        check(
            "permission.request id ajeno → unknown_command",
            errCode(e) === "unknown_command",
        );
    }

    // Eventos discrete: alta → emit → orden y payload; baja → gate.
    const ticks: number[] = [];
    const offTick = h.on("tick", (d) => {
        ticks.push((d as { v: number }).v);
    });
    try {
        await h.invoke("emitTick", { v: 1 });
        await h.invoke("emitTick", { v: 2 });
        check(
            "tick discrete: orden y payload",
            ticks.length === 2 && ticks[0] === 1 && ticks[1] === 2,
            String(ticks),
        );
    } catch (e) {
        check("tick discrete: orden y payload", false, errCode(e));
    }

    // Continuous: el carril coalesced del host puede colapsar emisiones —
    // el contrato exige que llegue el último valor, no cada emisión.
    const frames: number[] = [];
    const offFrame = h.on("frame", (d) => {
        frames.push((d as { v: number }).v);
    });
    try {
        await h.invoke("emitFrame", { v: 1 });
        await h.invoke("emitFrame", { v: 2 });
        check(
            "frame continuous: último valor llega",
            frames.length >= 1 && frames[frames.length - 1] === 2,
            String(frames),
        );
    } catch (e) {
        check("frame continuous: último valor llega", false, errCode(e));
    }

    // Gate del producer: tras off() un emit ya no llega a JS.
    offTick();
    offFrame();
    const n0 = ticks.length;
    try {
        await h.invoke("emitTick", { v: 9 });
        check("unsubscribe cierra el gate del host", ticks.length === n0);
    } catch (e) {
        check("unsubscribe cierra el gate del host", false, errCode(e));
    }

    // Cancelación cooperativa: p.cancel() rechaza `cancelled` y el host
    // recibe onCancel (la reply tardía del impl se descarta).
    const p = h.invoke("slow");
    p.cancel();
    try {
        await p;
        check("cancel de comando lento → cancelled", false);
    } catch (e) {
        check("cancel de comando lento → cancelled", errCode(e) === "cancelled");
    }

    // Host objects: create → props → método → release → handle_invalid.
    let probe: Awaited<ReturnType<ModuleHandle["createObject"]>> | null = null;
    try {
        probe = await h.createObject("probe");
        check(
            "probe/create → handleId + props",
            typeof probe.id === "string" && probe.props.n === 0,
        );
        const b = await probe.invoke("bump") as { n?: unknown };
        check("probe/bump → estado nativo", b?.n === 1);
    } catch (e) {
        check("probe/create → handleId + props", false, errCode(e));
    }
    if (probe) {
        await probe.release();
        try {
            await probe.invoke("bump");
            check("handle liberado → unavailable/handle_invalid", false);
        } catch (e) {
            check(
                "handle liberado → unavailable/handle_invalid",
                errCode(e) === "unavailable",
            );
        }
    }

    // Epoch: reset() invalida handles vivos localmente — un invoke
    // post-reset sobre el objeto no viaja (deadObject §7.4.2).
    rt.reset();
    if (probe) {
        try {
            await probe.invoke("bump");
            check("reset → handle de epoch viejo muerto", false);
        } catch (e) {
            check(
                "reset → handle de epoch viejo muerto",
                errCode(e) === "unavailable",
            );
        }
    }

    return reportOf(checks, neg.hello);
}

function reportOf(checks: TckCheck[], hello: ModuleHello | null): TckReport {
    let failed = 0;
    for (const c of checks) if (!c.ok) failed++;
    return {
        ok: failed === 0,
        passed: checks.length - failed,
        failed,
        checks,
        hello,
    };
}
