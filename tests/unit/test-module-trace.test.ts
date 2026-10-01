// Traza de módulos (ADR-0106): ring acotado de call/result/event con
// latencias — verificación contra un CommandBridge stub.
import { describe, it, expect } from "vitest";
import { createModuleRuntime } from "../../src/native/module";
import { createModuleTrace, setModuleTraceLive } from "../../src/native/trace";

function stubBridge() {
    const calls: { callId: number; module: string; command: string; args: string }[] = [];
    return {
        calls,
        bridge: {
            callCommand(callId: number, module: string, command: string, argsJson: string) {
                calls.push({ callId, module, command, args: argsJson });
            },
        },
    };
}

describe("ModuleTrace — ring de tráfico del canal (ADR-0106)", () => {
    it("graba call + result con latencia y match por callId", () => {
        const { bridge, calls } = stubBridge();
        const rt = createModuleRuntime(bridge);
        rt.trace(); // existe desde la construcción
        // call registrada al invocar (pre-result)
        const def = {
            name: "elur.test", abiVersion: 6, version: "1",
            capabilities: ["x"], commands: { ping: { input: {}, output: {} } },
        };
        rt.register(def as never);
        rt.module("elur.test")!.invoke("ping", { a: 1 });
        expect(calls.length).toBe(1);
        const trace1 = rt.trace().last();
        expect(trace1[trace1.length - 1].dir).toBe("call");
        expect(trace1[trace1.length - 1].module).toBe("elur.test");
        expect(trace1[trace1.length - 1].name).toBe("ping");
        // result con ms + data resumida
        rt.dispatchResult(calls[0].callId, true, { ok: 1 });
        const t2 = rt.trace().last();
        const res = t2[t2.length - 1];
        expect(res.dir).toBe("result");
        expect(res.callId).toBe(calls[0].callId);
        expect(typeof res.ms).toBe("number");
        expect(res.data).toContain("\"ok\":1");
    });

    it("graba error con code y eventos", () => {
        const { bridge, calls } = stubBridge();
        const rt = createModuleRuntime(bridge);
        rt.register({
            name: "m", abiVersion: 6, version: "1", capabilities: ["x"],
            commands: { c: { input: {}, output: {} } },
            events: { ev: { class: "discrete" } },
        } as never);
        rt.module("m")!.invoke("c").catch(() => { });
        rt.dispatchResult(calls[0].callId, false, { code: "denied", msg: "no" });
        const entries = rt.trace().last();
        const err = entries[entries.length - 1];
        expect(err.dir).toBe("error");
        expect(err.code).toBe("denied");
        // evento
        rt.dispatchEvent({ module: "m", event: "ev", data: { v: 2 } });
        const ev = rt.trace().last().pop()!;
        expect(ev.dir).toBe("event");
        expect(ev.name).toBe("ev");
    });

    it("acota el buffer (capacidad) y toNDJSON emite líneas", () => {
        const t = createModuleTrace(4);
        for (let i = 0; i < 7; i++) {
            t.record({ ts: i, dir: "call", module: "m", name: "c" + i });
        }
        expect(t.size).toBe(4);
        const last = t.last();
        expect(last[0].name).toBe("c3"); // las 3 primeras se perdieron
        expect(last[3].name).toBe("c6");
        const nd = t.toNDJSON().split("\n");
        expect(nd.length).toBe(4);
        expect(JSON.parse(nd[0]).name).toBe("c3");
    });

    it("live-mirror replica a console.log", () => {
        const t = createModuleTrace(4);
        const logs: string[] = [];
        const orig = console.log;
        console.log = (s: string) => logs.push(s);
        try {
            setModuleTraceLive(true);
            t.record({ ts: 1, dir: "call", module: "m", name: "x" });
            expect(logs.length).toBe(1);
            expect(logs[0]).toContain("[mod-trace]");
        } finally {
            setModuleTraceLive(false);
            console.log = orig;
        }
    });
});
