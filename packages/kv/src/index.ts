// @elurjs/kv — key-value store local sobre el contrato de módulos
// (ADR-0076). Segundo paquete de dominio del repo (tras @elurjs/i18n):
// ejercita la primitiva hostObjects end-to-end — `store` es un objeto
// nativo real creado por `<object>/create` (handleId opaco, ADR-0079
// §7.4), no una facade de comandos sueltos.
//
// CONTRATO:
//
//   const mount = mountEmbeddedApp(app, {
//       modules: { optional: [i18nModuleDef, kvModuleDef] },
//   });
//   await mount.ready;
//   const store = await createKvStore();  // ambient (ADR-0099)
//   // o explícito: createKvStore(mount.modules["kv"]) en tests.
//   await store.set("cart", "[1,2,3]");
//   const v = await store.get("cart");          // string | null
//   const off = store.onChanged(({key}) => …);  // evento por handle
//   await store.release();                      // §7.4.2 idempotente
//
//   // web — src/web.ts implementa el mismo contrato sobre localStorage
//   // (auto-registrada al importar "@elurjs/kv/web").
//
// Semántica: strings opacos — el paquete no serializa (la app decide
// JSON si quiere); `set`/`del` emiten `changed` con {handleId,key} —
// filtrado por handleId lo hace el runtime (cada store solo ve lo suyo).
// Backend: SharedPreferences dedicado "elur_kv" en Android,
// localStorage en web. Unavailable explícito: módulo ausente →
// createKvStore devuelve null (capacidad opcional, no excepción).

// Pre-publish: el contrato de módulos es co-versionado con el
// framework en este repo — al publicar, pasa a dep de @elurjs/universal.
import type {
    HostObjectHandle,
    ModuleEntry,
    ModuleHandle,
    NativeModuleDef,
} from "../../../src/native/module";
import { declareModule, NATIVE_ABI_VERSION, resolveModule, whenModule } from "../../../src/native/module";
import { effect } from "@elurjs/core/signals";
import type { Signal } from "@elurjs/core/signals";

export const KV_MODULE = "kv";

/** Manifiesto del módulo host: una primitiva hostObjects, sin commands. */
export const kvModuleDef: NativeModuleDef = {
    name: KV_MODULE,
    abiVersion: NATIVE_ABI_VERSION,
    version: "1.0.0",
    capabilities: ["local-kv"],
    // Android/Linux vía binding nativo (android//linux/ en el paquete); web vía
    // src/web.ts sobre localStorage (ADR-0082).
    platforms: ["android", "web", "linux"],
    fallback: { web: "./src/web.ts" },
    hostObjects: {
        store: {
            // Estado inicial devuelto por store/create (props vivas en
            // el handle — §7.4 del spec de módulos).
            props: { backend: "string" },
            methods: {
                get: {
                    input: { key: "string" },
                    output: { value: "string|null" },
                },
                set: {
                    input: { key: "string", value: "string" },
                    output: {},
                },
                del: { input: { key: "string" }, output: {} },
                keys: { input: {}, output: { keys: "string[]" } },
            },
            events: {
                // Discrete: el payload {handleId,key,value|null} viaja
                // en el envelope — no hay canal continuous en un KV.
                changed: { class: "discrete" },
            },
        },
    },
};

// ADR-0100: auto-declarado por import — mount lo negocia optional.
declareModule(kvModuleDef);

export type KvChangedEvent = {
    handleId?: unknown;
    key?: unknown;
    /** null = clave borrada. */
    value?: unknown;
};

/** Store nativo vivo — delgado sobre HostObjectHandle (§7.4). */
export type KvStore = {
    /** HandleId opaco asignado por el host. */
    readonly id: string;
    /** Backend real ("shared_prefs" | "localStorage"). */
    readonly backend: string;
    get(key: string): Promise<string | null>;
    set(key: string, value: string): Promise<unknown>;
    del(key: string): Promise<unknown>;
    keys(): Promise<string[]>;
    /** Suscripción a `changed` ya filtrada por este handleId. */
    onChanged(cb: (ev: KvChangedEvent) => void): () => void;
    /** Libera el objeto host-side — idempotente. */
    release(): Promise<unknown>;
};

function isHandle(m: ModuleEntry | ModuleHandle): m is ModuleHandle {
    return typeof (m as ModuleHandle).invoke === "function";
}

/**
 * Crea el host object `store` contra la entrada negociada. Sentinel
 * `unavailable`/ausencia/rechazo → null: la app decide su degradado
 * (cache en memoria, por ejemplo) — el paquete no esconde el fallo.
 */
export async function createKvStore(
    entry?: ModuleEntry | ModuleHandle | null,
): Promise<KvStore | null> {
    // ADR-0099: sin arg → registro ambient del mount vigente;
    // null explícito = opt-out.
    if (entry === undefined) entry = resolveModule(KV_MODULE);
    if (!entry || !isHandle(entry)) return null;
    let h: HostObjectHandle;
    try {
        h = await entry.createObject("store");
    } catch {
        return null;
    }
    return {
        id: h.id,
        backend: typeof h.props.backend === "string" ? h.props.backend : "unknown",
        async get(key) {
            const r = (await h.invoke("get", { key })) as { value?: unknown };
            return typeof r?.value === "string" ? r.value : null;
        },
        set: (key, value) => h.invoke("set", { key, value }),
        del: (key) => h.invoke("del", { key }),
        async keys() {
            const r = (await h.invoke("keys")) as { keys?: unknown };
            return Array.isArray(r?.keys) ? r.keys.map(String) : [];
        },
        onChanged: (cb) => h.on("changed", (d) => cb(d as KvChangedEvent)),
        release: () => h.release(),
    };
}

let sharedStore: Promise<KvStore | null> | undefined;

/**
 * ADR-0134 — signal persistido en el kv local (SharedPreferences en
 * Android, localStorage en web). Arranca solo: espera la negociación del
 * mount vigente (`whenModule`), aplica el valor guardado si `accept` lo
 * acepta y escribe en cada cambio (JSON). En SSR es inerte; en la
 * hidratación el valor llega tras el replay, nunca durante la adopción.
 *
 * ADR-0151 — el kv sobrevive upgrades de app y de envelope de snapshot:
 * es el store durable entre versiones. `accept` ES el punto de
 * migración por clave — validar forma/versión interna del valor y
 * devolver `undefined` para rechazar (el default queda y la próxima
 * escritura lo sobrescribe).
 *
 *   export const favorites = persisted(signal<string[]>([]), "app.favorites",
 *       (v) => Array.isArray(v) ? v as string[] : undefined);
 */
export function persisted<T>(
    sig: Signal<T>,
    key: string,
    accept: (stored: unknown) => T | undefined = (v) => v as T,
): Signal<T> {
    void whenModule(KV_MODULE).then(async (entry) => {
        sharedStore = sharedStore ?? createKvStore(entry);
        const store = await sharedStore;
        if (!store) return;
        try {
            const raw = await store.get(key);
            const v = raw === null ? undefined : accept(JSON.parse(raw));
            if (v !== undefined) sig.value = v;
        } catch {
            // Valor corrupto: se sobrescribe con el actual.
        }
        effect(() => {
            void store.set(key, JSON.stringify(sig.value)).catch(() => { });
        });
    });
    return sig;
}
