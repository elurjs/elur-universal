// Capa 4 del contrato de módulos (spec §14.2, ADR-0081): parser del DSL
// cerrado + proyecciones (facade TS, esqueleto Kotlin, mock host-side) —
// todo derivado del def validado, nada escrito a mano que pueda derivar.
import { describe, expect, it } from "vitest";
import {
    createModuleMock,
    generateKotlinModule,
    generateTsApi,
    parseSpecType,
    specTypeToString,
    specTypeToTs,
} from "../../src/native/codegen";
import { defineNativeModule, NATIVE_ABI_VERSION } from "../../src/native/module";
import type { NativeModuleDef } from "../../src/native/module";

const cameraDef = defineNativeModule({
    name: "elur.camera",
    abiVersion: NATIVE_ABI_VERSION,
    version: "0.1.0",
    capabilities: ["elur.camera", "elur.camera.preview"],
    platforms: ["android"],
    types: {
        GeoPoint: { lat: "number", lng: "number" },
    },
    commands: {
        takePhoto: {
            input: { quality: "number?", facing: "'front'|'back'?" },
            output: { uri: "string", width: "number", place: "GeoPoint|null" },
            threading: "worker",
            timeoutMs: 8000,
        },
    },
    hostObjects: {
        session: {
            props: { active: "boolean" },
            methods: { start: { input: {}, output: {} } },
            events: { error: { class: "discrete" } },
        },
    },
    platformViews: {
        preview: {
            props: { facing: "'front'|'back'", mirror: "boolean?" },
            events: { capture: { class: "discrete" } },
            fallbackWeb: true,
        },
    },
    events: { shutter: { class: "discrete" } },
});

describe("parseSpecType — DSL cerrado §6.2", () => {
    it("primitivos", () => {
        expect(parseSpecType("string")).toEqual(
            { kind: "primitive", name: "string", optional: false, nullable: false });
        for (const p of ["number", "boolean", "bytes"] as const) {
            const t = parseSpecType(p);
            expect(t.kind === "primitive" && t.name === p).toBe(true);
        }
    });

    it("optional ?", () => {
        const t = parseSpecType("number?");
        expect(t.optional).toBe(true);
        expect(t.nullable).toBe(false);
    });

    it("arrays: T[], T?[], T[]?", () => {
        const a = parseSpecType("string[]");
        expect(a.kind).toBe("array");
        expect(a.optional).toBe(false);
        expect((a as { element: { name: string } }).element.name).toBe("string");

        const elOpt = parseSpecType("number?[]");
        expect(elOpt.kind).toBe("array");
        expect(elOpt.optional).toBe(false);
        expect((elOpt as { element: { optional: boolean } }).element.optional).toBe(true);

        const arrOpt = parseSpecType("number[]?");
        expect(arrOpt.kind).toBe("array");
        expect(arrOpt.optional).toBe(true);
    });

    it("uniones literales con/sin ? y null", () => {
        const u = parseSpecType("'front'|'back'?");
        expect(u.kind).toBe("literal");
        expect((u as { values: string[] }).values).toEqual(["front", "back"]);
        expect(u.optional).toBe(true);

        const n = parseSpecType("'a'|'b'|null");
        expect(n.kind).toBe("literal");
        expect(n.nullable).toBe(true);

        // whitespace alrededor del | es legal
        expect(parseSpecType("'ring' | 'plain'").kind).toBe("literal");
    });

    it("refs y null union (T|null ≠ T?)", () => {
        const r = parseSpecType("StateSnapshot");
        expect(r.kind).toBe("ref");
        expect((r as { name: string }).name).toBe("StateSnapshot");

        const n = parseSpecType("StateSnapshot|null");
        expect(n.nullable).toBe(true);
        expect(n.optional).toBe(false);
    });

    it("rechaza lo fuera del DSL cerrado", () => {
        for (const s of [
            "string|number",      // unión de no-literales
            "Foo|'a'",            // mixta
            "null",               // null solo
            "|string",            // término vacío
            "'a",                 // literal sin cerrar
            "foo-bar",            // no ident
            "Map<string>",        // genéricos fuera del DSL
            "",
        ]) {
            expect(() => parseSpecType(s), s).toThrow();
        }
    });

    it("specTypeToString round-trip canónico", () => {
        for (const s of [
            "string", "number?", "'a'|'b'", "'a'|'b'?", "Foo", "Foo|null",
            "string[]", "number?[]", "number[]?",
        ]) {
            expect(specTypeToString(parseSpecType(s))).toBe(s);
        }
    });
});

describe("defineNativeModule — type-strings validadas", () => {
    it("type-string malformada es error del def", () => {
        expect(() => defineNativeModule({
            name: "x",
            abiVersion: NATIVE_ABI_VERSION,
            version: "1.0.0",
            capabilities: ["c"],
            commands: {
                bad: { input: { q: "Map<string>" }, output: {} },
            },
        })).toThrow(/type-string/);
    });

    it("props de hostObject/platformView también se validan", () => {
        expect(() => defineNativeModule({
            name: "x",
            abiVersion: NATIVE_ABI_VERSION,
            version: "1.0.0",
            capabilities: ["c"],
            platformViews: { v: { props: { p: "a|b" } } },
        })).toThrow();
    });
});

describe("generateTsApi — facade tipado", () => {
    const ts = generateTsApi(cameraDef);

    it("emite la marca de generado y la fuente", () => {
        expect(ts).toContain("Generated by elur plugin codegen");
        expect(ts).toContain("elur.camera@0.1.0");
    });

    it("comandos tipados con input/output del DSL", () => {
        expect(ts).toContain("takePhoto(input:");
        expect(ts).toContain("quality?: number");
        expect(ts).toContain('facing?: "front" | "back"');
        expect(ts).toContain("uri: string");
        expect(ts).toContain("width: number");
        expect(ts).toContain('this.h.invoke("takePhoto"');
    });

    it("struct nombrado proyecta interface; ref opaca proyecta unknown", () => {
        expect(ts).toContain("export interface GeoPoint {");
        expect(ts).toContain("lat: number");
        expect(ts).toContain("place: GeoPoint | null");
        expect(specTypeToTs(parseSpecType("Nada"), defTypes(cameraDef))).toBe("unknown");
        expect(specTypeToTs(parseSpecType("GeoPoint"), defTypes(cameraDef))).toBe("GeoPoint");
    });

    it("sentinel-aware: comandos rechazan unavailable sin bridge", () => {
        expect(ts).toContain('"status" in entry ? null : entry');
        expect(ts).toContain('return unavailable("elur.camera.takePhoto")');
        expect(ts).toContain('get available()');
    });

    it("host objects → clase wrapper con métodos/props/eventos tipados", () => {
        expect(ts).toContain("export class SessionObject {");
        expect(ts).toContain("onError(cb: (data: unknown) => void)");
        expect(ts).toContain('this.h.invoke("start"');
        expect(ts).toContain("createSession");
    });

    it("platformViews → método platformView con props/eventos del def", () => {
        expect(ts).toContain('platformView(this.entry, "preview"');
        expect(ts).toContain('facing: "front" | "back"');
        expect(ts).toContain("capture?: (data: unknown) => void");
    });

    it("eventos del módulo → on<Evento> tipado", () => {
        expect(ts).toContain("onShutter(cb: (data: unknown) => void)");
    });

    it("permissions → requestPermission tipado (§10.2, ADR-0093)", () => {
        const pdef = defineNativeModule({
            ...cameraDef,
            name: "elur.cam2",
            permissions: [{
                id: "camera", required: true,
                android: "android.permission.CAMERA",
            }],
        });
        const ts2 = generateTsApi(pdef);
        expect(ts2).toContain("requestPermission(id: string): Promise<boolean>");
        expect(ts2).toContain("this.h.requestPermission(id)");
        // Sin permissions el helper no existe en el facade.
        expect(ts).not.toContain("requestPermission");
    });
});

describe("generateKotlinModule — esqueleto host", () => {
    const kt = generateKotlinModule(cameraDef, { pkg: "com.elurjs.camera" });

    it("clase ElurModule con nombre del def", () => {
        expect(kt).toContain("package com.elurjs.camera");
        expect(kt).toContain("class ElurElurCameraModule(context: Context) : ElurModule, ElurEventSource, ElurPlatformViewSource");
        expect(kt).toContain('override val name = "elur.camera"');
    });

    it("dispatch por comando con extracción de args", () => {
        expect(kt).toContain('command == "takePhoto"');
        expect(kt).toContain('args.has("quality")');
        expect(kt).toContain('args.getDouble("quality")');
        expect(kt).toContain('reply.err("unknown_command"');
    });

    it("structs nombrados → data class con fromJson", () => {
        expect(kt).toContain("data class GeoPoint(");
        expect(kt).toContain("val lat: Double");
        expect(kt).toContain("fun fromJson(o: JSONObject): GeoPoint");
    });

    it("hostObjects → HandleTable + create/método/release + onSessionEnd", () => {
        expect(kt).toContain("private val sessionHandles = HandleTable()");
        expect(kt).toContain('command == "release"');
        expect(kt).toContain('command.startsWith("session/")');
        expect(kt).toContain('"create" ->');
        expect(kt).toContain("sessionHandles.releaseAll()");
        expect(kt).toContain('reply.err("unavailable", "handle_invalid")');
    });

    it("eventos → ElurEventSource; platformViews → ElurPlatformViewSource", () => {
        expect(kt).toContain("onEventSubscription");
        expect(kt).toContain("PlatformViewEmit");
        expect(kt).toContain('"preview" to {');
    });

    it("threading/timeoutMs del def → overrides del host (ADR-0094)", () => {
        // takePhoto declara threading:"worker" + timeoutMs:8000
        expect(kt).toContain('override fun threading(command: String): String');
        expect(kt).toContain('"takePhoto" -> "worker"');
        expect(kt).toContain('override fun timeoutMs(command: String): Long');
        expect(kt).toContain('"takePhoto" -> 8000L');
    });

    it("permissions del def → mapa id→permiso Android (ADR-0093)", () => {
        const pdef = defineNativeModule({
            ...cameraDef,
            name: "elur.cam2",
            permissions: [
                { id: "camera", required: true, android: "android.permission.CAMERA" },
                { id: "mic", required: false },  // sin mapeo android → ausente del mapa
            ],
        });
        const kt2 = generateKotlinModule(pdef, { pkg: "com.elurjs.camera" });
        expect(kt2).toContain("override val permissions = mapOf(");
        expect(kt2).toContain('"camera" to "android.permission.CAMERA"');
        expect(kt2).not.toContain('"mic"');
    });
});

describe("createModuleMock — módulo host-side conforme al def", () => {
    it("comando declarado → defaults por shape del output", () => {
        const m = createModuleMock(cameraDef);
        let got: string | null = null;
        m.onCommand(1, "takePhoto", "{}", {
            ok: (j) => { got = j; },
            err: () => { },
        });
        expect(got).not.toBeNull();
        const data = JSON.parse(got as unknown as string);
        expect(data.uri).toBe("");
        expect(data.width).toBe(0);
        // GeoPoint declarado → struct con defaults; nullable pero no opcional → presente
        expect(data.place).toEqual({ lat: 0, lng: 0 });
    });

    it("comando no declarado → unknown_command canónico", () => {
        const m = createModuleMock(cameraDef);
        let code: string | null = null;
        m.onCommand(1, "zoom", "{}", {
            ok: () => { },
            err: (c) => { code = c; },
        });
        expect(code).toBe("unknown_command");
    });

    it("ciclo de vida de handles: create → método → release → handle_invalid", () => {
        const m = createModuleMock(cameraDef);
        const replies: Array<{ ok: boolean; json: string }> = [];
        const reply = {
            ok: (j: string) => replies.push({ ok: true, json: j }),
            err: (c: string, m: string) => replies.push({ ok: false, json: c + ": " + m }),
        };
        m.onCommand(1, "session/create", "{}", reply);
        const created = JSON.parse(replies[0].json);
        expect(typeof created.handleId).toBe("string");
        expect(created.active).toBe(false);   // props inicial por shape
        expect(m.liveHandles()).toEqual([created.handleId]);

        m.onCommand(2, "session/start", JSON.stringify({ handleId: created.handleId }), reply);
        expect(replies[1].ok).toBe(true);

        // handle muerto → handle_invalid
        m.onCommand(3, "session/start", '{"handleId":"h-99"}', reply);
        expect(replies[2].json).toContain("handle_invalid");

        // release idempotente
        m.onCommand(4, "release", JSON.stringify({ handleId: created.handleId }), reply);
        m.onCommand(5, "release", JSON.stringify({ handleId: created.handleId }), reply);
        expect(replies[3].ok && replies[4].ok).toBe(true);
        expect(m.liveHandles()).toEqual([]);

        // onSessionEnd purga (ADR-0079 §7.4.3)
        m.onCommand(6, "session/create", "{}", reply);
        expect(m.liveHandles().length).toBe(1);
        m.onSessionEnd();
        expect(m.liveHandles()).toEqual([]);
    });

    it("método de objeto no declarado → unknown_command", () => {
        const m = createModuleMock(cameraDef);
        let id = "";
        m.onCommand(1, "session/create", "{}", {
            ok: (j) => { id = JSON.parse(j).handleId; }, err: () => { },
        });
        let code: string | null = null;
        m.onCommand(2, "session/zoom", JSON.stringify({ handleId: id }), {
            ok: () => { }, err: (c) => { code = c; },
        });
        expect(code).toBe("unknown_command");
    });

    it("permission.request: id declarado → granted; ajeno → unknown_command (§10.2)", () => {
        const pdef = defineNativeModule({
            ...cameraDef,
            name: "elur.cam2",
            permissions: [{ id: "camera", required: true }],
        });
        const m = createModuleMock(pdef);
        const out: string[] = [];
        const reply = {
            ok: (j: string) => out.push("ok:" + j),
            err: (c: string) => out.push("err:" + c),
        };
        m.onCommand(1, "permission.request", '{"id":"camera"}', reply);
        expect(out[0]).toBe('ok:{"granted":true}');
        m.onCommand(2, "permission.request", '{"id":"mic"}', reply);
        expect(out[1]).toBe("err:unknown_command");
        // Def sin permissions → el comando estándar no existe.
        const m2 = createModuleMock(cameraDef);
        m2.onCommand(3, "permission.request", '{"id":"camera"}', reply);
        expect(out[2]).toBe("err:unknown_command");
    });
});

function defTypes(def: NativeModuleDef) {
    return def.types;
}
