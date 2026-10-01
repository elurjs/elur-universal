// @vitest-environment jsdom
// ADR-0082 — fallback.web: la variante web de un módulo es un
// WebModule (espejo JS de ElurModule) auto-registrado por el entry que
// `def.fallback.web` nombra. mountWebApp negocia sobre un
// ModuleRuntime local — mismas semánticas que el host embebido.
import { describe, it, expect, beforeEach } from "vitest";
import { mountWebApp } from "../../src/app/web";
import { defineApp } from "../../src/app/types";
import { ui } from "../../src/ir/ui";
import {
    defineNativeModule,
    NATIVE_ABI_VERSION,
} from "../../src/native/module";
import type { ModuleEntry, ModuleHandle, NativeModuleDef } from "../../src/native/module";
import {
    createWebModuleRuntime,
    registerWebModule,
    registeredWebModules,
    unregisterWebModule,
} from "../../src/native/webModule";
import type { WebModule } from "../../src/native/webModule";

function isModuleHandle(e: ModuleEntry | undefined): e is ModuleHandle {
    return !!e && typeof (e as ModuleHandle).invoke === "function";
}

const echoDef: NativeModuleDef = {
    name: "elur.echo",
    abiVersion: NATIVE_ABI_VERSION,
    version: "1.0.0",
    capabilities: ["elur.echo"],
    platforms: ["web"],
    fallback: { web: "./echo.web.ts" },
    commands: {
        ping: { input: { msg: "string" }, output: { pong: "string" } },
    },
    events: { tick: { class: "discrete" } },
    hostObjects: {
        counter: {
            methods: {
                inc: { input: { by: "number?" }, output: { n: "number" } },
            },
            props: { n: "number" },
        },
    },
};

/** Impl de referencia: eco + evento + un hostObject contador. */
function echoImpl(): WebModule & {
    subs: Array<{ event: string; active: boolean }>;
    sessions: number;
    emitTick(v: number): void;
} {
    let emit: ((e: string, d: string) => void) | null = null;
    let n = 0;
    const impl: WebModule & {
        subs: Array<{ event: string; active: boolean }>;
        sessions: number;
        emitTick(v: number): void;
    } = {
        name: "elur.echo",
        subs: [] as Array<{ event: string; active: boolean }>,
        sessions: 0,
        emitTick(v: number) {
            emit?.("tick", JSON.stringify({ v }));
        },
        attach(e) { emit = e; },
        onEventSubscription(event, active) {
            impl.subs.push({ event, active });
        },
        onSessionEnd() { impl.sessions++; n = 0; },
        onCommand(_callId, command, argsJson, reply) {
            const args = JSON.parse(argsJson) as Record<string, unknown>;
            if (command === "ping") {
                reply.ok(JSON.stringify({ pong: String(args.msg) }));
                return;
            }
            if (command === "counter/create") {
                reply.ok(JSON.stringify({ handleId: "h-web-1", n }));
                return;
            }
            if (command === "counter/inc") {
                n += typeof args.by === "number" ? args.by : 1;
                reply.ok(JSON.stringify({ n }));
                return;
            }
            if (command === "release") {
                reply.ok("{}");
                return;
            }
            reply.err("unknown_command", command);
        },
    };
    return impl;
}

beforeEach(() => {
    unregisterWebModule("elur.echo");
    unregisterWebModule("elur.perm");
});

describe("ADR-0082 — def.fallback", () => {
    it("fallback.web válido en def pasa la validación", () => {
        expect(defineNativeModule(echoDef).fallback?.web)
            .toBe("./echo.web.ts");
    });

    it("fallback.web vacío → error del def", () => {
        expect(() => defineNativeModule({
            ...echoDef, fallback: { web: "" },
        })).toThrow(/fallback\.web/);
    });

    it("fallback.web sin 'web' en platforms → inalcanzable, error", () => {
        expect(() => defineNativeModule({
            ...echoDef,
            platforms: ["android"],
        })).toThrow(/platforms/);
    });
});

describe("ADR-0082 — runtime web local", () => {
    it("impl registrada → negotiate entrega handle real", async () => {
        registerWebModule(echoImpl());
        const rt = createWebModuleRuntime();
        const neg = await rt.negotiate({ required: [echoDef] });
        expect(neg.ok).toBe(true);
        expect(neg.hello?.platform).toBe("web");
        expect(neg.hello?.modules).toEqual(["elur.echo"]);
        const h = neg.handles["elur.echo"];
        expect(isModuleHandle(h)).toBe(true);
        if (isModuleHandle(h)) {
            const r = await h.invoke("ping", { msg: "hola" }) as
                { pong: string };
            expect(r.pong).toBe("hola");
        }
    });

    it("impl ausente → optional sentinel, required missing", async () => {
        const rt = createWebModuleRuntime();
        const neg = await rt.negotiate({
            required: [echoDef],
            optional: [{ ...echoDef, name: "elur.echo2" }],
        });
        expect(neg.ok).toBe(false);
        expect(neg.missing).toEqual(["elur.echo"]);
        expect(neg.handles["elur.echo"]).toEqual({
            status: "unavailable", reason: "capability", name: "elur.echo",
        });
        expect(neg.handles["elur.echo2"]).toEqual({
            status: "unavailable", reason: "capability", name: "elur.echo2",
        });
    });

    it("platforms sin 'web' → excluido aunque la impl esté registrada", async () => {
        registerWebModule(echoImpl());
        const def = { ...echoDef, platforms: ["android"] };
        delete (def as Partial<NativeModuleDef>).fallback;
        const rt = createWebModuleRuntime();
        const neg = await rt.negotiate({ optional: [def] });
        expect(neg.handles["elur.echo"]).toEqual({
            status: "unavailable", reason: "capability", name: "elur.echo",
        });
    });

    it("eventos: subscribe gatea al producer y emit llega al listener", async () => {
        const impl = echoImpl();
        registerWebModule(impl);
        const rt = createWebModuleRuntime();
        const neg = await rt.negotiate({ optional: [echoDef] });
        const h = neg.handles["elur.echo"];
        expect(isModuleHandle(h)).toBe(true);
        if (!isModuleHandle(h)) return;
        const seen: number[] = [];
        const off = h.on("tick", (d) => seen.push((d as { v: number }).v));
        expect(impl.subs).toEqual([{ event: "tick", active: true }]);
        impl.emitTick(7);
        expect(seen).toEqual([7]);
        off();
        expect(impl.subs[1]).toEqual({ event: "tick", active: false });
    });

    it("hostObjects viajan por el mismo wire (<obj>/create, release)", async () => {
        registerWebModule(echoImpl());
        const rt = createWebModuleRuntime();
        const neg = await rt.negotiate({ optional: [echoDef] });
        const h = neg.handles["elur.echo"];
        if (!isModuleHandle(h)) return;
        const counter = await h.createObject("counter");
        expect(counter.id).toBe("h-web-1");
        const r = await counter.invoke("inc", { by: 5 }) as { n: number };
        expect(r.n).toBe(5);
        await counter.release();
    });

    it("reset() cierra la sesión — onSessionEnd en las impls", async () => {
        const impl = echoImpl();
        registerWebModule(impl);
        const rt = createWebModuleRuntime();
        await rt.negotiate({ optional: [echoDef] });
        rt.reset();
        expect(impl.sessions).toBe(1);
    });

    it("reply.ok con JSON inválido → error internal", async () => {
        registerWebModule({
            name: "elur.echo",
            onCommand(_id, _c, _a, reply) { reply.ok("no-json{{{"); },
        });
        const rt = createWebModuleRuntime();
        const neg = await rt.negotiate({ optional: [echoDef] });
        const h = neg.handles["elur.echo"];
        if (!isModuleHandle(h)) return;
        await expect(h.invoke("ping")).rejects.toThrow(/JSON/);
    });

    // §10.2/ADR-0093 — el comando estándar lo atiende el bridge, no
    // onCommand: el hook requestPermission del impl corre el flujo web.
    it("permission.request enruta al hook del impl (no a onCommand)", async () => {
        const permDef: NativeModuleDef = {
            ...echoDef,
            name: "elur.perm",
            permissions: [{ id: "cam", required: true, web: "camera" }],
        };
        let onCmd = 0;
        registerWebModule({
            name: "elur.perm",
            onCommand(_id, _c, _a, reply) {
                onCmd++;
                reply.err("unknown_command", "nunca");
            },
            requestPermission(id, reply) {
                reply.ok(JSON.stringify({ granted: id === "cam" }));
            },
        });
        const rt = createWebModuleRuntime();
        const neg = await rt.negotiate({ optional: [permDef] });
        const h = neg.handles["elur.perm"];
        expect(isModuleHandle(h)).toBe(true);
        if (!isModuleHandle(h)) return;
        expect(await h.requestPermission("cam")).toBe(true);
        expect(onCmd).toBe(0);   // el comando estándar no cae al impl
        // id ajeno al def → la puerta JS rechaza antes del bridge.
        await expect(h.requestPermission("mic"))
            .rejects.toMatchObject({ code: "unknown_command" });
    });

    it("permission.request sin hook del impl → unavailable", async () => {
        const permDef: NativeModuleDef = {
            ...echoDef,
            name: "elur.perm",
            permissions: [{ id: "cam", required: true, web: "camera" }],
        };
        registerWebModule({
            name: "elur.perm",
            onCommand(_id, _c, _a, reply) { reply.ok("{}"); },
        });
        const rt = createWebModuleRuntime();
        const neg = await rt.negotiate({ optional: [permDef] });
        const h = neg.handles["elur.perm"];
        if (!isModuleHandle(h)) return;
        await expect(h.requestPermission("cam"))
            .rejects.toMatchObject({ code: "unavailable" });
    });
});

describe("ADR-0082 — mountWebApp", () => {
    const doc = () => defineApp(ui`<column><text>x</text></column>`);

    it("required con impl registrada → mount con handle real", async () => {
        registerWebModule(echoImpl());
        const h = await mountWebApp(doc(), document.createElement("div"), {
            modules: { required: [echoDef] },
        });
        const entry = h.modules["elur.echo"];
        expect(isModuleHandle(entry)).toBe(true);
        if (isModuleHandle(entry)) {
            const r = await entry.invoke("ping", { msg: "ok" }) as
                { pong: string };
            expect(r.pong).toBe("ok");
        }
        h.dispose();
    });

    it("required sin impl → aborta con module_not_found", async () => {
        await expect(mountWebApp(doc(), document.createElement("div"), {
            modules: { required: [echoDef] },
        })).rejects.toThrow(/module_not_found|variante web/);
    });

    it("optional sin impl → sentinel unavailable", async () => {
        const h = await mountWebApp(doc(), document.createElement("div"), {
            modules: { optional: [echoDef] },
        });
        expect(h.modules["elur.echo"]).toEqual({
            status: "unavailable", reason: "capability", name: "elur.echo",
        });
        h.dispose();
    });

    it("registeredWebModules refleja register/unregister", () => {
        expect(registeredWebModules()).toEqual([]);
        registerWebModule(echoImpl());
        expect(registeredWebModules()).toEqual(["elur.echo"]);
        unregisterWebModule("elur.echo");
        expect(registeredWebModules()).toEqual([]);
    });
});
