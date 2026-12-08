// src/sdui/envelope.ts — envelope SDUI versionado: validación estática
// y materialización para montar por el pipeline estándar.
// ADR-0182 — `sdui` es la versión del dialecto (independiente de
// IR_VERSION: el lowering emite siempre al IR vigente). El rechazo
// estricto se conserva: `sdui` distinto o documento con errores de
// esquema → throw antes de tocar el reconciler.

import { signal, type Signal } from "@elurjs/core/signals";
import { ELEMENT_CATALOG } from "../ir/catalog";
import {
    PROPS_CAPABILITY, STRICT_FLEXBOX_KEYS, isPortableProp,
    type CapabilityPlatform, type HandlerDescriptor, type IRDocument,
} from "../ir/schema";
import { isSemanticProp } from "../ir/semantics";
import {
    registerTransition, type TransitionDef,
} from "../router/transitions";
import { diagnostic, hasErrors, type Diagnostic } from "./diagnostics";
import { collectRefs, validateExpr, type Expr } from "./expr";
import { runIntents, type Intent, type IntentContext } from "./intents";
import { lowerDocument, type LoweredDoc, type RichNode } from "./lower";
import {
    materializeMachines, validateMachines, type SduiMachine,
} from "./machines";
import { checkIntentManifest, type SduiManifest } from "./manifest";
import { checkSigShape, type SduiSig } from "./sign";
import {
    hasDynamicImport, isWorkletSrcLiteral, materializeWorklets,
    SDUI_WORKLET_MAX_SRC, type SduiWorkletSpec,
} from "./worklets";

export const SDUI_LEGACY_VERSION = 1;
export const SDUI_VERSION = 2;
export const SDUI_SUPPORTED_VERSIONS = [1, 2] as const;

export function isSupportedSduiVersion(v: unknown): v is 1 | 2 {
    return v === 1 || v === 2;
}

/** Envelope del dialecto — contexto del documento fuera del IR
 *  (schema.ts: «capabilities vive en el envelope SDUI/transporte»).
 *  ADR-0227: en v2 añade context binding firmado (`aud`, `docId`, `tenant`,
 *  `sessionId`, `notBefore`). */
export type SduiEnvelope = {
    sdui: number;                                   // 1 (legado) | 2 (ADR-0227)
    /** ADR-0227 — identificador de aplicación destino (`applicationId`/`bundleId`). */
    aud?: string;
    /** ADR-0227 — identificador lógico del documento (impide cross-document replay). */
    docId?: string;
    /** ADR-0227 — aislamiento multi-tenant firmado. */
    tenant?: string;
    /** ADR-0227 — vinculación a sesión de usuario. */
    sessionId?: string;
    doc: {
        root?: RichNode;
        /** Descriptores adicionales — nunca `kind:"js"` remoto
         *  (ADR-0037: las funciones no serializan). */
        handlers?: Record<string, HandlerDescriptor>;
        /** ADR-0165/0182 — specs de worklet como dato: la única lógica
         *  que viaja en el documento (`src` es código bajo la misma
         *  firma que el resto del envelope). Los marcadores
         *  `scrollFx`/`rowFx`/`dragFx` del dialecto los referencian por
         *  nombre; el cliente los materializa (sdui/worklets.ts). */
        worklets?: Record<string, SduiWorkletSpec>;
        /** ADR-0165 — transiciones declarativas por nombre: se
         *  registran en el router al montar (`registerTransition`); el
         *  intent `nav` las referencia con `transition:"nombre"`. */
        transitions?: Record<string, TransitionDef>;
        /** ADR-0182 §P3b+ — statecharts planos como dato: cada máquina
         *  materializa una signal homónima con el estado vigente; el
         *  intent `{send:{machine,event}}` aplica la transición
         *  (guarda `cond` Expr + `do` encadenado). Sin jerarquía ni
         *  paralelos — límite declarado del dialecto. */
        machines?: Record<string, SduiMachine>;
        /** ADR-0242 — intents declarativos ejecutados una sola vez al montar el documento en modo `live`. */
        onMount?: Intent[];
        /** ADR-0242 — intents declarativos ejecutados cuando la pantalla recupera foco (ej. tras volver de Ajustes del SO). */
        onFocus?: Intent[];
    };
    /** Signals iniciales del documento — materializadas al montar. */
    signals?: Record<string, unknown>;
    /** Vocabulario que el documento requiere (nodos, intents). */
    requires?: { nodes?: string[]; intents?: string[] };
    profile?: string;
    /** Validador opaco del documento (etiqueta del servidor): el
     *  cliente lo devuelve en `POST /serve {etag}`; el gateway
     *  responde 304 cuando coincide — la copia cacheada sigue
     *  vigente. La firma cubre el campo: un etag firmado no puede
     *  revivir una copia manipulada. */
    etag?: string;
    /** Frescura en SEGUNDOS desde el fetch del cliente
     *  (`envelopeFresh`): dentro de la ventana la copia sirve sin red;
     *  vencida/ausente/0 → revalidar (con `etag` si lo hay). Un
     *  restore jamás monta una copia vencida sin revalidar. */
    ttl?: number;
    /** ADR-0185 §anti-replay — contador monótono por documento (firma
     *  lo cubre): el cliente que conoce `lastSeq` rechaza
     *  `seq <= lastSeq` — un envelope viejo firmado válidamente no
     *  puede reenviarse (rollback). */
    seq?: number;
    /** ADR-0227 — inicio de ventana de validez firmada (epoch ms). */
    notBefore?: number;
    /** ADR-0185 §anti-replay — caducidad firmada (epoch ms): el doc
     *  deja de ser válido en `now > notAfter` aunque la copia esté en
     *  caché y la firma verifique — `sdui.env.expired`. */
    notAfter?: number;
    sig?: SduiSig;                     // firma ed25519 (sign.ts §seguridad)
};

export type MountedSdui = {
    document: IRDocument;
    signals: Record<string, Signal<unknown>>;
    handlers: Record<string, (e?: unknown) => void>;
    diagnostics: Diagnostic[];
    /** ADR-0242 — ejecuta `doc.onMount` (si existe); invocado una vez tras montar la superficie viva. */
    runOnMount?: () => Promise<void>;
    /** ADR-0242 — ejecuta `doc.onFocus` (si existe); invocado al recuperar foco / volver de Ajustes del SO. */
    runOnFocus?: () => Promise<void>;
};

// refs locales disponibles dentro de `do`-blocks (ADR-0182).
const LOCAL_REFS = new Set(["result", "event"]);

/** Opciones del validador — `manifest` autoriza intents (P3a),
 *  `platform` aplica la matriz `PROPS_CAPABILITY`/`ELEMENT_CATALOG`
 *  (la función de perfil que usará el gateway). */
export type ValidateOpts = {
    manifest?: SduiManifest;
    platform?: CapabilityPlatform;
    /** El perfil/política exige `sig` bien formado — la verificación
     *  criptográfica es paso async aparte (`verifyEnvelopeSignature`). */
    requireSig?: boolean;
    /** ADR-0185 §autorización — concesiones por firmante (política del
     *  cliente, resuelta por kid tras verificar la firma). Cada clase
     *  ausente queda sin restricción; `"*"` = todas; array = lista
     *  cerrada (modules admite comodín `"mod.*"`; nav/hosts por
     *  prefijo). Viola → `sdui.grant.*`. */
    grants?: SignerGrants;
    /** Reloj inyectable para `notAfter` (ms epoch) — determinismo en
     *  tests/paridad; por defecto `Date.now()`. */
    nowMs?: number;
};

/** ADR-0185 — mínimo privilegio por firmante: qué superficie de
 *  intents puede invocar un envelope emitido por `kid`. La clave es
 *  del cliente (trust boundary), nunca del documento. */
export type SignerGrants = {
    /** comandos `module` permitidos — `"mod.cmd"` exacto o `"mod.*"`. */
    modules?: string[] | "*";
    /** nombres `emit` permitidos (acciones locales). */
    emit?: string[] | "*";
    /** máquinas `send` permitidas. */
    send?: string[] | "*";
    /** prefijos de `nav` permitidos. */
    nav?: string[] | "*";
    /** egreso http permitido para `module:http.request` — host o
     *  `host:port` (sin esquema); `*` = sin restricción de egreso. */
    hosts?: string[] | "*";
    /** ADR-0188 — worklets `src` permitidos, por nombre declarado en
     *  `doc.worklets`. Con `grants` presente el defecto es DENEGAR. */
    worklets?: string[] | "*";
    /** ADR-0234 — funciones de renderer permitidas para A2UI v1.0
     *  `callRendererFunction` (least-privilege estricto). */
    rendererFunctions?: string[] | "*";
    /** ADR-0242 — permisos del SO permitidos para intents `permission` (`"location"`, `"camera"`, `"*"`...). */
    permissions?: string[] | "*";
};

function walkRich(
    n: unknown,
    path: string,
    diags: Diagnostic[],
    declared: Set<string>,
    opts?: ValidateOpts,
    worklets?: Set<string>,
    machines?: Record<string, SduiMachine>,
): void {
    if (n === null || typeof n !== "object") {
        diags.push(diagnostic("sdui.node.shape", "schema", "error",
            `nodo inválido en ${path}`));
        return;
    }
    const node = n as RichNode;
    const nodeId = typeof node.id === "string" ? node.id : undefined;
    const isWhen = node.when !== undefined || node.then !== undefined;
    const isSwitch = node.switch !== undefined || node.cases !== undefined;

    if (isWhen && isSwitch) {
        diags.push(diagnostic("sdui.node.wrapper", "schema", "error",
            "wrappers `when` y `switch` son excluyentes", { nodeId }));
    }
    if ((isWhen || isSwitch) && node.type !== undefined) {
        diags.push(diagnostic("sdui.node.wrapper", "schema", "error",
            "un wrapper no puede llevar `type`", { nodeId }));
    }
    if (!isWhen && !isSwitch && typeof node.type !== "string") {
        diags.push(diagnostic("sdui.node.type", "schema", "error",
            "nodo sin `type` ni wrapper", { nodeId }));
    } else if (typeof node.type === "string" &&
        !(node.type in ELEMENT_CATALOG)) {
        diags.push(diagnostic("sdui.node.catalog", "capability", "error",
            `type "${node.type}" fuera de ELEMENT_CATALOG`, { nodeId }));
    } else if (opts?.platform && typeof node.type === "string") {
        const mat = ELEMENT_CATALOG[node.type]?.[opts.platform];
        if (typeof mat === "string" && mat.startsWith("—")) {
            diags.push(diagnostic("sdui.node.platform", "capability",
                "error", `type "${node.type}" sin materialización en ` +
            `${opts.platform}`,
                { nodeId, profile: opts.platform, actual: mat }));
        }
    }
    if (node.props && node.type !== "platform-view") {
        for (const k of Object.keys(node.props)) {
            if (k === "text") {
                diags.push(diagnostic("sdui.prop.text", "schema", "error",
                    'prop "text" no existe; el contenido textual va en el campo directo `text` del nodo',
                    {
                        nodeId,
                        hint: 'usa { "type": "text", "text": "..." } fuera de props',
                    }));
                continue;
            }
            if (!isPortableProp(k) && !isSemanticProp(k) &&
                k !== "as" && k !== "dir" && k !== "layoutParams" &&
                STRICT_FLEXBOX_KEYS.has(k)) {
                diags.push(diagnostic("sdui.prop.style_in_props", "schema", "error",
                    `"${k}" es una clave de estilo, no de props`,
                    { nodeId, hint: `mueve "${k}" a node.style` }));
            }
        }
    }
    if (node.style) {
        for (const k of Object.keys(node.style)) {
            if (!STRICT_FLEXBOX_KEYS.has(k)) {
                if (k.includes("-")) {
                    const camel = k.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
                    diags.push(diagnostic("sdui.style.kebab", "schema", "error",
                        `clave de estilo en kebab-case "${k}" — el vocabulario exige camelCase`,
                        {
                            nodeId,
                            ...(STRICT_FLEXBOX_KEYS.has(camel) ? { expected: camel } : {}),
                            hint: `usa "${camel}" en node.style`,
                        }));
                } else {
                    diags.push(diagnostic("sdui.style.unknown", "schema", "warn",
                        `clave de estilo desconocida "${k}" — ignorada en hosts nativos`,
                        { nodeId, hint: "consulta styleKeys en sdui_catalog" }));
                }
            }
        }
    }
    if (opts?.platform && node.props) {
        for (const k of Object.keys(node.props)) {
            const entry = PROPS_CAPABILITY[k];
            if (!entry) continue;
            const lvl = entry[opts.platform];
            if (lvl === "no") {
                diags.push(diagnostic("sdui.prop.platform", "capability",
                    "error", `prop "${k}" no soportada en ${opts.platform}`,
                    {
                        nodeId, profile: opts.platform,
                        hint: entry.note
                    }));
            } else if (lvl === "approx") {
                diags.push(diagnostic("sdui.prop.platform", "capability",
                    "warn", `prop "${k}" aproximada en ${opts.platform}`,
                    {
                        nodeId, profile: opts.platform,
                        hint: entry.divergence
                            ? `${entry.divergence.class} — ${entry.divergence.adr}`
                            : entry.note
                    }));
            }
        }
    }

    const checkExpr = (e: unknown, where: string): void => {
        diags.push(...validateExpr(e, nodeId));
        for (const ref of collectRefs(e)) {
            if (!declared.has(ref) && !LOCAL_REFS.has(ref)) {
                diags.push(diagnostic("sdui.ref.undeclared", "schema",
                    "error", `ref no declarada en signals: ${ref}`,
                    { nodeId, hint: `declara "${ref}" en envelope.signals` }));
            }
        }
    };

    /** Marcador worklet por nombre (`"w"` | `{worklet:"w"}`) — exige
     *  declaración en `doc.worklets` (fail-closed: un nombre desconocido
     *  es error de esquema, no silencio). */
    const checkFx = (v: unknown, where: string): void => {
        if (v === undefined) return;
        // Worklet resuelto (composición local — nunca por JSON remoto).
        if ((v as { __isWorklet?: unknown }).__isWorklet === true) return;
        const name = typeof v === "string" ? v
            : v !== null && typeof v === "object" &&
                typeof (v as { worklet?: unknown }).worklet === "string"
                ? (v as { worklet: string }).worklet
                : null;
        if (name === null) {
            diags.push(diagnostic("sdui.worklet.ref", "schema", "error",
                `${where} exige nombre de worklet`, { nodeId }));
        } else if (worklets && !worklets.has(name)) {
            diags.push(diagnostic("sdui.worklet.unknown", "schema",
                "error", `${where}: worklet "${name}" no declarado ` +
            "en doc.worklets", { nodeId }));
        }
    };
    checkFx(node.dragFx, "dragFx");

    if (isWhen) {
        checkExpr(node.when, "when");
        walkRich(node.then, path + "/then", diags, declared, opts, worklets, machines);
        if (node.else !== undefined) {
            walkRich(node.else, path + "/else", diags, declared, opts,
                worklets, machines);
        }
        return;
    }
    if (isSwitch) {
        checkExpr(node.switch, "switch");
        for (const [k, c] of Object.entries(node.cases ?? {})) {
            walkRich(c, `${path}/case:${k}`, diags, declared, opts,
                worklets, machines);
        }
        if (node.default !== undefined) {
            walkRich(node.default, path + "/default", diags, declared, opts,
                worklets, machines);
        }
        return;
    }
    if (typeof node.text === "object" && node.text !== null &&
        "expr" in node.text) {
        checkExpr((node.text as { expr: Expr }).expr, "text");
    }
    for (const map of [node.props, node.style]) {
        if (!map) continue;
        for (const [k, v] of Object.entries(map)) {
            if (v !== null && typeof v === "object" && "expr" in
                (v as object)) {
                checkExpr((v as { expr: Expr }).expr, k);
            }
        }
    }
    if (node.events) {
        for (const [ev, spec] of Object.entries(node.events)) {
            if (spec && typeof spec === "object" && "do" in spec) {
                const list = (spec as { do: unknown }).do;
                if (!Array.isArray(list)) {
                    diags.push(diagnostic("sdui.event.do", "schema",
                        "error", `evento ${ev}: "do" exige array`,
                        { nodeId }));
                    continue;
                }
                for (const it of list) {
                    validateIntent(it, diags, declared, nodeId, opts?.manifest,
                        machines, opts?.grants);
                }
            } else if (!(spec && typeof spec === "object" &&
                "handler" in spec)) {
                diags.push(diagnostic("sdui.event.shape", "schema",
                    "error", `evento ${ev} inválido`, { nodeId }));
            }
        }
    }
    const list = node.list;
    if (list !== null && typeof list === "object") {
        const li = list as {
            items?: unknown; fields?: unknown; renderItem?: unknown;
        };
        if (li.items !== null && typeof li.items === "object" &&
            "expr" in li.items) {
            checkExpr((li.items as { expr: Expr }).expr, "list.items");
        }
        if (li.fields !== undefined &&
            !(Array.isArray(li.fields) &&
                li.fields.every((f) => typeof f === "string"))) {
            diags.push(diagnostic("sdui.list.fields", "schema", "error",
                "`list.fields` exige array de strings", { nodeId }));
        }
        const fields = new Set<string>(
            Array.isArray(li.fields)
                ? (li.fields as unknown[]).filter(
                    (f): f is string => typeof f === "string")
                : []);
        checkFx((li as { scrollFx?: unknown }).scrollFx, "list.scrollFx");
        checkFx((li as { rowFx?: unknown }).rowFx, "list.rowFx");
        if (li.renderItem !== null && typeof li.renderItem === "object") {
            // Las refs del template resuelven contra los campos
            // declarados — sin `fields`, un {ref} de fila cae en
            // sdui.ref.undeclared (declararlos es la forma honesta).
            walkRich(li.renderItem as RichNode, `${path}/row`, diags,
                new Set([...declared, ...fields]), opts, worklets,
                machines);
        } else if (typeof li.renderItem !== "string") {
            diags.push(diagnostic("sdui.list.renderItem", "schema",
                "error", "list sin `renderItem` — template o id de " +
            "factory requerido", { nodeId }));
        }
    }
    if (node.fallback !== undefined) {
        walkRich(node.fallback, `${path}/fallback`, diags, declared, opts,
            worklets, machines);
    }
    node.children?.forEach((c, i) =>
        walkRich(c, `${path}/c${i}`, diags, declared, opts, worklets, machines));
}

/** Módulos sensibles bloqueados por defecto en `action.module` salvo concesión explícita. */
export const SENSITIVE_ACTION_MODULES: ReadonlySet<string> = new Set([
    "secure_storage",
    "auth_session",
    "crypto",
    "kv",
    "http",
]);

function extractLitString(v: unknown): string {
    if (typeof v === "string") return v;
    if (v !== null && typeof v === "object" && "lit" in v &&
        typeof (v as { lit?: unknown }).lit === "string") {
        return (v as { lit: string }).lit;
    }
    return "";
}

function extractLitObject(v: unknown): Record<string, unknown> | undefined {
    const raw = v !== null && typeof v === "object" && "lit" in v
        ? (v as { lit?: unknown }).lit
        : v;
    return raw !== null && typeof raw === "object" && !Array.isArray(raw)
        ? (raw as Record<string, unknown>)
        : undefined;
}

/** ¿El grant cubre el nombre? `undefined` = clase no restringida;
 *  `"*"` = toda; array = lista cerrada. `dotWild` permite "mod.*"
 *  como comodín de prefijo de comando; `prefixed` casa por prefijo
 *  (paths nav, hosts http). */
export function grantAllows(
    list: string[] | "*" | undefined, value: string,
    opts?: { dotWild?: boolean; prefixed?: boolean },
): boolean {
    if (list === undefined || list === "*") return true;
    return list.some((g) => g === value ||
        (opts?.dotWild && g.endsWith(".*") &&
            value.startsWith(g.slice(0, -1))) ||
        (opts?.prefixed && value.startsWith(g)));
}

/** Host del url para el grant `hosts` — parseo manual (los motores
 *  embebidos no garantizan `URL`). */
export function urlHost(u: unknown): string | undefined {
    if (typeof u !== "string") return undefined;
    const m = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/([^/?#]+)/.exec(u);
    return m ? m[1] : undefined;
}

function validateIntent(
    it: unknown,
    diags: Diagnostic[],
    declared: Set<string>,
    nodeId?: string,
    manifest?: SduiManifest,
    machines?: Record<string, SduiMachine>,
    grants?: SignerGrants,
): void {
    if (it === null || typeof it !== "object") {
        diags.push(diagnostic("sdui.intent.shape", "schema", "error",
            "intent mal formado", { nodeId }));
        return;
    }
    const o = it as Record<string, unknown>;
    if (manifest) checkIntentManifest(o, manifest, diags, nodeId);
    if ("module" in o) {
        const t = o.module;
        if (typeof t !== "string" || t.lastIndexOf(".") < 1 ||
            t.lastIndexOf(".") === t.length - 1) {
            diags.push(diagnostic("sdui.intent.module", "schema", "error",
                "module intent sin forma `mod.cmd`", { nodeId }));
        } else if (!grantAllows(
            grants?.modules, t, { dotWild: true })) {
            diags.push(diagnostic("sdui.grant.module", "intent-auth",
                "error", `module "${t}" fuera de la concesión del ` +
            "firmante", { nodeId }));
        } else if (t === "http.request" && grants?.hosts !== undefined) {
            const url = (o.args as { url?: unknown } | undefined)?.url;
            const host = urlHost(url);
            if (!host || !grantAllows(grants.hosts, host)) {
                diags.push(diagnostic("sdui.grant.hosts", "intent-auth",
                    "error", `egreso http.request a host no concedido: ` +
                `${String(url)}`, { nodeId }));
            }
        }
    } else if ("set" in o) {
        if (typeof o.set !== "string") {
            diags.push(diagnostic("sdui.intent.set", "schema", "error",
                "`set` exige nombre de signal", { nodeId }));
        } else if (!declared.has(o.set)) {
            diags.push(diagnostic("sdui.intent.set", "schema", "error",
                `set sobre signal no declarada: ${o.set}`,
                { nodeId, hint: `declara "${o.set}" en envelope.signals` }));
        }
    } else if ("emit" in o) {
        if (typeof o.emit !== "string") {
            diags.push(diagnostic("sdui.intent.emit", "schema", "error",
                "`emit` exige nombre de acción", { nodeId }));
        } else if (!grantAllows(grants?.emit, o.emit)) {
            diags.push(diagnostic("sdui.grant.emit", "intent-auth",
                "error", `emit "${o.emit}" fuera de la concesión del ` +
            "firmante", { nodeId }));
        } else if (o.emit === "a2ui.module") {
            const emitArgs = (o.args && typeof o.args === "object")
                ? (o.args as Record<string, unknown>) : undefined;
            const call = extractLitString(emitArgs?.call);
            const dot = call.lastIndexOf(".");
            if (dot < 1 || dot === call.length - 1) {
                diags.push(diagnostic("sdui.intent.module", "schema", "error",
                    `a2ui.module sin forma mod.cmd: "${call}"`, { nodeId }));
            } else {
                const modName = call.slice(0, dot);
                const cmdName = call.slice(dot + 1);
                const explicitInManifest = Boolean(manifest?.modules?.[modName]?.[cmdName]);
                if (manifest?.modules !== undefined && !explicitInManifest) {
                    diags.push(diagnostic("sdui.intent.module", "intent-auth", "error",
                        `a2ui.module "${call}" fuera de manifest.modules`, { nodeId }));
                }
                if (grants !== undefined) {
                    if (!grantAllows(grants.modules ?? [], call, { dotWild: true })) {
                        diags.push(diagnostic("sdui.grant.module", "intent-auth", "error",
                            `a2ui.module "${call}" fuera de la concesión del firmante`, { nodeId }));
                    }
                    if (call === "http.request" && grants.hosts !== undefined) {
                        const modArgs = extractLitObject(emitArgs?.args);
                        const host = urlHost(modArgs?.url);
                        if (!host || !grantAllows(grants.hosts, host)) {
                            diags.push(diagnostic("sdui.grant.hosts", "intent-auth", "error",
                                `egreso a2ui.module http.request a host no concedido: ${String(modArgs?.url)}`,
                                { nodeId }));
                        }
                    }
                } else if (SENSITIVE_ACTION_MODULES.has(modName) && !explicitInManifest) {
                    diags.push(diagnostic("sdui.grant.module", "intent-auth", "error",
                        `módulo sensible "${call}" bloqueado por defecto en action.module (requiere grants.modules o manifest.modules explícito)`,
                        { nodeId }));
                }
            }
        }
    } else if ("send" in o) {
        const t = o.send;
        const ok = t !== null && typeof t === "object" &&
            typeof (t as { machine?: unknown }).machine === "string" &&
            typeof (t as { event?: unknown }).event === "string";
        if (!ok) {
            diags.push(diagnostic("sdui.intent.send", "schema", "error",
                "`send` exige {machine, event}", { nodeId }));
        } else if (!grantAllows(
            grants?.send, (t as { machine: string }).machine)) {
            diags.push(diagnostic("sdui.grant.send", "intent-auth",
                "error", `send a máquina fuera de la concesión: ` +
            (t as { machine: string }).machine, { nodeId }));
        } else if (machines) {
            const m = machines[(t as { machine: string }).machine];
            if (!m) {
                diags.push(diagnostic("sdui.intent.send", "schema",
                    "error", `send a máquina no declarada: ` +
                (t as { machine: string }).machine,
                    {
                        nodeId,
                        hint: "declara la máquina en doc.machines"
                    }));
            } else {
                const ev = (t as { event: string }).event;
                const handled = Object.values(m.states).some(
                    (s) => s !== null && typeof s === "object" &&
                        s.on !== undefined && ev in s.on);
                if (!handled) {
                    diags.push(diagnostic("sdui.machine.event", "schema",
                        "error", `send: evento "${ev}" no manejado por ` +
                    `ningún estado de "${m.initial}"`, { nodeId }));
                }
            }
        }
    } else if ("nav" in o) {
        const t = o.nav;
        const ok = typeof t === "string" ||
            (t !== null && typeof t === "object" &&
                typeof (t as { path?: unknown }).path === "string");
        if (!ok) {
            diags.push(diagnostic("sdui.intent.nav", "schema", "error",
                "`nav` exige path o {path, params?, transition?}",
                { nodeId }));
        } else if (t !== null && typeof t === "object" &&
            (t as { transition?: unknown }).transition !== undefined &&
            typeof (t as { transition?: unknown }).transition !==
            "string") {
            diags.push(diagnostic("sdui.intent.nav", "schema", "error",
                "`nav.transition` exige nombre de transición",
                { nodeId }));
        }
        const navPath = typeof t === "string" ? t
            : (t as { path?: string }).path;
        if (typeof navPath === "string" &&
            !grantAllows(grants?.nav, navPath, { prefixed: true })) {
            diags.push(diagnostic("sdui.grant.nav", "intent-auth",
                "error", `nav "${navPath}" fuera de la concesión del ` +
            "firmante", { nodeId }));
        }
    } else if ("permission" in o) {
        const p = o.permission as Record<string, unknown> | null;
        const validAct = p !== null && typeof p === "object" &&
            (p.action === "check" || p.action === "request" || p.action === "openSettings");
        if (!validAct) {
            diags.push(diagnostic("sdui.intent.permission", "schema", "error",
                "`permission` exige {action: 'check'|'request'|'openSettings', name?}", { nodeId }));
        } else {
            if (p.action !== "openSettings" && (typeof p.name !== "string" || !p.name)) {
                diags.push(diagnostic("sdui.intent.permission", "schema", "error",
                    `permission.${String(p.action)} exige \`name\``, { nodeId }));
            }
            if (typeof p.statusSignal === "string" && !declared.has(p.statusSignal)) {
                diags.push(diagnostic("sdui.intent.permission", "schema", "error",
                    `permission.statusSignal no declarada: ${p.statusSignal}`, { nodeId }));
            }
            const permTarget = p.action === "openSettings" ? "openSettings" : String(p.name ?? "");
            if (grants?.permissions !== undefined && !grantAllows(grants.permissions, permTarget)) {
                diags.push(diagnostic("sdui.grant.permission", "intent-auth", "error",
                    `permiso "${permTarget}" fuera de la concesión del firmante`, { nodeId }));
            }
        }
    } else {
        diags.push(diagnostic("sdui.intent.unknown", "schema", "warn",
            `intent sin tipo conocido`, { nodeId }));
    }
    // Exprs dentro de args
    const args = (o as { args?: unknown }).args;
    if (args && typeof args === "object") {
        for (const v of Object.values(args)) {
            diags.push(...validateExpr(v, nodeId));
            for (const ref of collectRefs(v)) {
                if (!declared.has(ref) && !LOCAL_REFS.has(ref)) {
                    diags.push(diagnostic("sdui.ref.undeclared", "schema",
                        "error", `ref no declarada: ${ref}`, { nodeId }));
                }
            }
        }
    }
}

/** ¿El árbol usa `do`-blocks? Recorrido estructural — un `includes`
 *  sobre el JSON daría falsos positivos con textos que contengan
 *  `"do"`. Compartido con el gateway (rechazo de intents en static). */
export function hasDoBlocks(n: unknown): boolean {
    if (n === null || typeof n !== "object") return false;
    const node = n as RichNode;
    for (const spec of Object.values(node.events ?? {})) {
        if (spec && typeof spec === "object" && "do" in spec) return true;
    }
    if (node.then && hasDoBlocks(node.then)) return true;
    if (node.else && hasDoBlocks(node.else)) return true;
    for (const c of Object.values(node.cases ?? {})) {
        if (hasDoBlocks(c)) return true;
    }
    if (node.default && hasDoBlocks(node.default)) return true;
    const rt = (node.list as { renderItem?: unknown } | undefined)
        ?.renderItem;
    if (rt && typeof rt === "object" && hasDoBlocks(rt)) return true;
    return (node.children ?? []).some(hasDoBlocks);
}

/** Validación estática — nunca lanza; un documento remoto malformado
 *  produce diagnósticos, no un throw tardío. `opts.manifest` autoriza
 *  intents (sin manifiesto se reporta `sdui.manifest.absent` como info
 *  cuando el documento usa `do`-blocks); `opts.platform` aplica la
 *  matriz de capabilities del perfil declarado. */
export function validateEnvelope(
    env: unknown,
    opts?: ValidateOpts,
): { ok: boolean; diagnostics: Diagnostic[] } {
    const diags: Diagnostic[] = [];
    const e = env as SduiEnvelope | null | undefined;
    if (e === null || typeof e !== "object") {
        diags.push(diagnostic("sdui.envelope.shape", "schema", "error",
            "envelope no es objeto"));
        return { ok: false, diagnostics: diags };
    }
    if (!isSupportedSduiVersion(e.sdui)) {
        diags.push(diagnostic("sdui.version", "schema", "error",
            `sdui=${String(e.sdui)} no soportada`,
            { expected: "1 | 2", actual: String(e.sdui) }));
    }
    for (const f of ["aud", "docId", "tenant", "sessionId"] as const) {
        if (e[f] !== undefined && (typeof e[f] !== "string" || e[f]!.length === 0)) {
            diags.push(diagnostic("sdui.env.shape", "schema", "error",
                `${f} exige string no vacío`));
        }
    }
    diags.push(...checkSigShape(e, opts?.requireSig ?? false));
    // ADR-0185 / ADR-0227 — forma de los campos temporales y ventana de validez.
    for (const f of ["seq", "notBefore", "notAfter"] as const) {
        if (e[f] !== undefined &&
            (typeof e[f] !== "number" || !isFinite(e[f] as number))) {
            diags.push(diagnostic("sdui.env.shape", "schema", "error",
                `${f} exige número finito`));
        }
    }
    if (typeof e.seq === "number" &&
        (e.seq < 0 || Math.floor(e.seq) !== e.seq)) {
        diags.push(diagnostic("sdui.env.shape", "schema", "error",
            "seq exige entero no negativo (contador monótono)"));
    }
    const now = opts?.nowMs ?? Date.now();
    if (typeof e.notBefore === "number" && now < e.notBefore) {
        diags.push(diagnostic("sdui.env.not_yet_valid", "intent-auth", "error",
            "envelope aún no válido (notBefore en el futuro)"));
    }
    if (typeof e.notAfter === "number" && now > e.notAfter) {
        diags.push(diagnostic("sdui.env.expired", "intent-auth", "error",
            "envelope caducado (notAfter vencido) — documento firmado " +
            "fuera de ventana no monta"));
    }
    const declared = new Set(Object.keys(e.signals ?? {}));
    for (const name of declared) {
        if (name.startsWith("__sdui_") || LOCAL_REFS.has(name)) {
            diags.push(diagnostic("sdui.signals.reserved", "schema",
                "error", `nombre de signal reservado: ${name}`));
        }
    }
    const h = e.doc?.handlers ?? {};
    for (const [name, hd] of Object.entries(h)) {
        if (hd && typeof hd === "object" && hd.kind === "js") {
            diags.push(diagnostic("sdui.handlers.js", "schema", "error",
                `handler ${name} declara kind:"js" — las funciones no ` +
                "serializan (ADR-0037); usa intents `do` o `command`"));
        }
    }
    const wkSpecs = e.doc?.worklets ?? {};
    for (const [name, spec] of Object.entries(wkSpecs)) {
        if (spec === null || typeof spec !== "object" ||
            typeof spec.src !== "string" || spec.src.length === 0) {
            diags.push(diagnostic("sdui.worklet.src", "schema", "error",
                `worklet "${name}" sin \`src\` válido`));
            continue;
        }
        if (spec.src.length > SDUI_WORKLET_MAX_SRC) {
            diags.push(diagnostic("sdui.worklet.size", "schema", "error",
                `worklet "${name}": src excede ${SDUI_WORKLET_MAX_SRC} ` +
                `bytes (${spec.src.length})`,
                { expected: `<= ${SDUI_WORKLET_MAX_SRC}` }));
        }
        // ADR-0188 — clase `worklets`: con `grants` presente el defecto
        // es denegar (`?? []`), porque un worklet es código del
        // firmante aunque pase el chequeo de forma y el lockdown.
        if (opts?.grants &&
            !grantAllows(opts.grants.worklets ?? [], name)) {
            diags.push(diagnostic("sdui.grant.worklet", "intent-auth",
                "error", `worklet "${name}" fuera de la concesión ` +
            "del firmante",
                {
                    hint: "concede `worklets` en SignerGrants o migra " +
                        "el fx al AST aritmético (clamp/lerp/interpolate)"
                }));
        }
        // ADR-0185 — solo función literal: una expresión con efectos
        // (IIFE) ejecutaría código del firmante en el materializador.
        if (!isWorkletSrcLiteral(spec.src)) {
            diags.push(diagnostic("sdui.worklet.form", "schema", "error",
                `worklet "${name}": src no es función literal`));
        } else if (hasDynamicImport(spec.src)) {
            // import() es sintaxis — no lo alcanza el sombreado de
            // globals; el módulo cargado correría con los globals
            // reales del contexto (canal de egreso/carga).
            diags.push(diagnostic("sdui.worklet.src", "schema", "error",
                `worklet "${name}": src contiene import() dinámico`));
        }
        for (const [local, sig] of Object.entries(spec.capture ?? {})) {
            if (typeof sig !== "string") {
                diags.push(diagnostic("sdui.worklet.signal", "schema",
                    "error", `worklet "${name}": captura "${local}" ` +
                "exige nombre de signal"));
            } else if (!declared.has(sig)) {
                diags.push(diagnostic("sdui.worklet.signal", "schema",
                    "error", `worklet "${name}": captura "${local}" → ` +
                `signal no declarada: ${sig}`,
                    { hint: `declara "${sig}" en envelope.signals` }));
            }
        }
    }
    for (const [name, def] of Object.entries(e.doc?.transitions ?? {})) {
        if (def === null || typeof def !== "object") {
            diags.push(diagnostic("sdui.transition.shape", "schema",
                "error", `transición "${name}" no es un TransitionDef`));
        }
    }
    // Statecharts planos — los nombres de máquina pasan a `declared`
    // (una máquina ES una signal) y al set que valida los `send`.
    const machineDefs = e.doc?.machines ?? {};
    const machineNames = new Set(Object.keys(machineDefs));
    validateMachines(machineDefs, declared, diags, {
        expr: (x, where) => {
            diags.push(...validateExpr(x, undefined));
            for (const ref of collectRefs(x)) {
                if (!declared.has(ref) && !machineNames.has(ref) &&
                    !LOCAL_REFS.has(ref)) {
                    diags.push(diagnostic("sdui.ref.undeclared", "schema",
                        "error", `ref no declarada en ${where}: ${ref}`));
                }
            }
        },
        intent: (it) =>
            validateIntent(it, diags, declared, undefined,
                opts?.manifest, machineDefs, opts?.grants),
    });
    if (e.doc?.root === undefined) {
        diags.push(diagnostic("sdui.doc.root", "schema", "error",
            "doc.root ausente"));
    } else {
        if (hasDoBlocks(e.doc.root) && !opts?.manifest) {
            diags.push(diagnostic("sdui.manifest.absent", "intent-auth",
                "info",
                "do-blocks sin manifiesto — intents no verificados",
                {
                    hint: "provee SduiManifest (manifestFromDefs + " +
                        "acciones/rutas de la app)"
                }));
        }
        walkRich(e.doc.root, "/root", diags, declared, opts,
            new Set(Object.keys(wkSpecs)), machineDefs);
    }
    for (const [hookName, list] of [
        ["onMount", e.doc?.onMount],
        ["onFocus", e.doc?.onFocus],
    ] as const) {
        if (list === undefined) continue;
        if (!Array.isArray(list)) {
            diags.push(diagnostic(`sdui.doc.${hookName}`, "schema", "error",
                `doc.${hookName} debe ser un array de intents`));
        } else {
            for (const it of list) {
                validateIntent(it, diags, declared, hookName,
                    opts?.manifest, machineDefs, opts?.grants);
            }
        }
    }
    return { ok: !hasErrors(diags), diagnostics: diags };
}

export type SduiError = Error & { diagnostics: Diagnostic[] };
function fail(msg: string, diagnostics: Diagnostic[]): never {
    const err = new Error(msg) as SduiError;
    err.diagnostics = diagnostics;
    throw err;
}

/** Materializa el envelope: valida, crea signals, baja el dialecto a
 *  `IRDocument` vigente y materializa los handlers `do`. El resultado
 *  alimenta `createReconciler` por el pipeline de siempre. Rechazo
 *  estricto: versión distinta o errores → `SduiError` con diagnósticos.
 *  `opts.mode:"static"` es el camino del gateway — evalúa condicionales
 *  y exprs una vez con las signals iniciales (IR plano, sin derivadas). */
export function mountEnvelope(
    env: SduiEnvelope,
    deps: Omit<IntentContext, "signals">,
    opts?: ValidateOpts & { mode?: "live" | "static" },
): MountedSdui {
    const { ok, diagnostics } = validateEnvelope(env, opts);
    if (!ok) {
        fail("[elur/sdui] envelope rechazado", diagnostics);
    }
    const signals: Record<string, Signal<unknown>> = {};
    for (const [k, v] of Object.entries(env.signals ?? {})) {
        signals[k] = signal(v);
    }
    // ADR-0165 — worklets como dato: `src` evalúa a Worklet vivo (solo
    // live — el gateway static no ejecuta worklets del doc); las
    // transiciones declarativas se registran por nombre en el router.
    const mk = opts?.mode === "static"
        ? { worklets: {}, diagnostics: [] as Diagnostic[] }
        : materializeWorklets(env.doc?.worklets, signals);
    for (const [name, def] of Object.entries(env.doc?.transitions ?? {})) {
        registerTransition(name, def);
    }
    // Statecharts — cada máquina es una signal homónima con el estado
    // vigente; el intent `send` las conduce. En static también se
    // materializan: el estado inicial es dato y condiciona el render.
    const machines = materializeMachines(env.doc?.machines, signals);
    const intents: IntentContext = { ...deps, signals, machines };
    const lowered = lowerDocument(
        env.doc as { root?: RichNode; handlers?: Record<string, HandlerDescriptor> },
        { signals, intents, mode: opts?.mode, worklets: mk.worklets },
    );
    if (hasErrors(lowered.diagnostics)) {
        fail("[elur/sdui] documento rechazado en lowering",
            [...diagnostics, ...mk.diagnostics, ...lowered.diagnostics]);
    }
    const onMountIntents = Array.isArray(env.doc?.onMount) ? env.doc.onMount : undefined;
    const onFocusIntents = Array.isArray(env.doc?.onFocus) ? env.doc.onFocus : undefined;
    let mountedOnce = false;
    return {
        document: lowered.document,
        signals,
        handlers: lowered.handlers,
        diagnostics: [
            ...diagnostics, ...mk.diagnostics, ...lowered.diagnostics,
        ],
        ...(onMountIntents && opts?.mode !== "static"
            ? {
                runOnMount: async () => {
                    if (mountedOnce) return;
                    mountedOnce = true;
                    await runIntents(onMountIntents, intents);
                },
            }
            : {}),
        ...(onFocusIntents && opts?.mode !== "static"
            ? {
                runOnFocus: async () => {
                    await runIntents(onFocusIntents, intents);
                },
            }
            : {}),
    };
}
