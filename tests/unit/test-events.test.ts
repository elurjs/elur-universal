// Contrato EventEnvelope (V14/ADR-0047): forma única de entrega de
// eventos en web y Android — makeEnvelope construye, parseEnvelope
// valida fail-closed el JSON que cruza el bridge.
import { describe, it, expect } from "vitest";
import {
    makeEnvelope, parseEnvelope, EVENT_CONTRACT_VERSION,
} from "../../src/events";

describe("EventEnvelope — contrato V14", () => {
    it("makeEnvelope produce la forma canónica", () => {
        const ev = makeEnvelope("input", "user",
            { text: "café", progress: 0.4, composing: false }, 12345);
        expect(ev).toEqual({
            v: EVENT_CONTRACT_VERSION,
            event: "input",
            origin: "user",
            ts: 12345,
            data: { text: "café", progress: 0.4, composing: false },
        });
    });

    it("round-trip JSON (el camino real del bridge Android)", () => {
        const ev = makeEnvelope("scroll", "user", { y: 120, vh: 800 }, 7);
        const parsed = parseEnvelope(JSON.stringify(ev));
        expect(parsed).toEqual(ev);
    });

    it("parseEnvelope rechaza lo que no es el contrato (fail-closed)", () => {
        expect(parseEnvelope("not json")).toBeNull();
        expect(parseEnvelope("")).toBeNull();
        expect(parseEnvelope("[1,2]")).toBeNull();
        expect(parseEnvelope("{}")).toBeNull();
        // Versión distinta → null (version skew explícito, nunca degradado)
        expect(parseEnvelope(JSON.stringify({
            v: EVENT_CONTRACT_VERSION + 1,
            event: "input", origin: "user", ts: 1, data: {},
        }))).toBeNull();
        // Sin origin declarado → null: la app no puede distinguir gesto
        // real de mutación programática — inaceptable para el contrato.
        expect(parseEnvelope(JSON.stringify({
            v: EVENT_CONTRACT_VERSION, event: "input", ts: 1, data: {},
        }))).toBeNull();
        // origin fuera del vocabulario → null
        expect(parseEnvelope(JSON.stringify({
            v: EVENT_CONTRACT_VERSION, event: "input",
            origin: "robot", ts: 1, data: {},
        }))).toBeNull();
        // ts ausente o no numérico → null
        expect(parseEnvelope(JSON.stringify({
            v: EVENT_CONTRACT_VERSION, event: "input",
            origin: "user", data: {},
        }))).toBeNull();
        // data ausente o primitiva → null (todos los payloads son objetos)
        expect(parseEnvelope(JSON.stringify({
            v: EVENT_CONTRACT_VERSION, event: "input",
            origin: "user", ts: 1,
        }))).toBeNull();
        expect(parseEnvelope(JSON.stringify({
            v: EVENT_CONTRACT_VERSION, event: "input",
            origin: "user", ts: 1, data: 5,
        }))).toBeNull();
    });
});
