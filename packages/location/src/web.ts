// @elurjs/location — variante web del módulo "location" (ADR-0082):
// `fallback.web` de locationModuleDef; se auto-registra al importarse.
// navigator.geolocation.getCurrentPosition ya hace el request de
// permiso del navegador — el diálogo web equivale al runtime
// permission Android; PositionError.code se mapea al vocabulario del
// contrato (permission_denied / unavailable / timeout).

import { registerWebModule } from "../../../src/native/webModule";
import { LOCATION_MODULE } from "./index";

declare const navigator: {
    geolocation?: {
        getCurrentPosition(
            ok: (pos: {
                coords: {
                    latitude: number;
                    longitude: number;
                    accuracy: number | null;
                };
            }) => void,
            err?: (e: { code: number }) => void,
            opts?: Record<string, unknown>,
        ): void;
    };
} | undefined;

registerWebModule({
    name: LOCATION_MODULE,
    onCommand(_callId, command, _argsJson, reply) {
        if (command !== "locate") {
            reply.err("unknown_command", command);
            return;
        }
        const geo = navigator?.geolocation;
        if (!geo) {
            reply.err("unavailable", "sin navigator.geolocation");
            return;
        }
        geo.getCurrentPosition(
            (pos) => {
                const c = pos.coords;
                reply.ok(JSON.stringify({
                    lat: c.latitude,
                    lng: c.longitude,
                    accuracy: typeof c.accuracy === "number" ? c.accuracy : null,
                }));
            },
            (e) => {
                // W3C: 1 PERMISSION_DENIED, 2 POSITION_UNAVAILABLE, 3 TIMEOUT.
                const code = e.code === 1 ? "permission_denied"
                    : e.code === 3 ? "timeout" : "unavailable";
                reply.err(code, "geolocation error " + e.code);
            },
            { timeout: 10000, maximumAge: 60000 },
        );
    },
    // §10.2 — el bridge enruta aquí el comando estándar. El navegador
    // no tiene request suelto para geolocation: el diálogo lo dispara
    // la propia API, así que el flujo es un fix real — err 1 (negado)
    // → {granted:false}, fix conseguido → {granted:true}.
    requestPermission(_id, reply) {
        const geo = navigator?.geolocation;
        if (!geo) {
            reply.err("unavailable", "sin navigator.geolocation");
            return;
        }
        geo.getCurrentPosition(
            () => reply.ok('{"granted":true}'),
            (e) => {
                if (e.code === 1) reply.ok('{"granted":false}');
                else {
                    reply.err(
                        e.code === 3 ? "timeout" : "unavailable",
                        "geolocation error " + e.code,
                    );
                }
            },
            { timeout: 10000, maximumAge: 60000 },
        );
    },
});
