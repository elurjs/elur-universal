// @elurjs/kv — variante web del módulo "kv" (ADR-0082): `fallback.web`
// de kvModuleDef; se auto-registra al importarse, simétrico al
// registry.register(ElurKvModule(ctx)) del composition root Android.
// Mismo contrato que el binding nativo: comandos
// "store/create|get|set|del|keys" y "release" sobre una tabla de
// handles propia; cada store emite `changed` con {handleId,key,value}
// tras set/del — el runtime filtra por handleId antes de llegar a la
// app. Backend: localStorage (ausente en workers/tests → Map en
// memoria, mismo contrato).

import { registerWebModule } from "../../../src/native/webModule";
import { KV_MODULE } from "./index";

declare const localStorage: {
    getItem(k: string): string | null;
    setItem(k: string, v: string): void;
    removeItem(k: string): void;
    key(i: number): string | null;
    readonly length: number;
} | undefined;

const PREFIX = "elur.kv.";

type Backing = {
    getItem(k: string): string | null;
    setItem(k: string, v: string): void;
    removeItem(k: string): void;
    key(i: number): string | null;
    readonly length: number;
};

const mem = new Map<string, string>();
const memBacking: Backing = {
    getItem: (k) => (mem.has(k) ? mem.get(k)! : null),
    setItem: (k, v) => void mem.set(k, v),
    removeItem: (k) => void mem.delete(k),
    key: (i) => Array.from(mem.keys())[i] ?? null,
    get length() { return mem.size; },
};

function backing(): Backing {
    return typeof localStorage !== "undefined" && localStorage
        ? localStorage
        : memBacking;
}

const stores = new Map<string, { id: string }>();
let seq = 0;
const BACKEND = typeof localStorage !== "undefined" && localStorage
    ? "localStorage"
    : "memory";
// El runtime invierte attach() al abrir la sesión — queda inyectado
// antes de cualquier comando.
let emit: (event: string, dataJson: string) => void = () => { };

registerWebModule({
    name: KV_MODULE,
    attach(e) { emit = e; },
    onCommand(_callId, command, argsJson, reply) {
        const args = argsJson ? JSON.parse(argsJson) : {};
        switch (command) {
            case "store/create": {
                const id = "h-" + ++seq;
                stores.set(id, { id });
                reply.ok(JSON.stringify({ handleId: id, backend: BACKEND }));
                return;
            }
            case "release": {
                stores.delete(String(args.handleId));
                reply.ok("{}");
                return;
            }
            default: break;
        }
        const store = stores.get(String(args.handleId));
        if (!store) {
            reply.err("unavailable", "handle_invalid");
            return;
        }
        switch (command) {
            case "store/get":
                reply.ok(JSON.stringify({ value: backing().getItem(PREFIX + String(args.key)) }));
                return;
            case "store/set":
                backing().setItem(PREFIX + String(args.key), String(args.value));
                emit("changed", JSON.stringify({
                    handleId: store.id, key: String(args.key), value: String(args.value),
                }));
                reply.ok("{}");
                return;
            case "store/del":
                backing().removeItem(PREFIX + String(args.key));
                emit("changed", JSON.stringify({
                    handleId: store.id, key: String(args.key), value: null,
                }));
                reply.ok("{}");
                return;
            case "store/keys": {
                const b = backing();
                const keys: string[] = [];
                for (let i = 0; i < b.length; i++) {
                    const k = b.key(i);
                    if (k && k.indexOf(PREFIX) === 0) keys.push(k.slice(PREFIX.length));
                }
                reply.ok(JSON.stringify({ keys }));
                return;
            }
            default:
                reply.err("unknown_command", "comando desconocido: " + command);
        }
    },
});
