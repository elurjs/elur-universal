// examples/crud-ai/server.ts — Ejemplo oficial CRUD completo + Auth JWT + Sesiones
// multi-usuario aisladas + SQLite + Multipart Upload + Agente MCP (ADR-0242).
//
// Ejecutar: bun examples/crud-ai/server.ts
// Endpoints:
//   POST /api/login                → { username, password } → { token, user }
//   GET  /api/tasks                → tareas del usuario autenticado (JWT)
//   POST /api/tasks                → crea tarea (JSON)
//   PATCH /api/tasks/:id           → actualiza tarea (title/done)
//   DELETE /api/tasks/:id          → elimina tarea
//   POST /api/upload               → recibe multipart/form-data (adjunto)
//   GET  /stream?access_token=...  → SSE aislado por usuario (Juan ≠ María)
//   GET  /poll                     → snapshot aislado por usuario
//   POST /action                   → acciones A2UI con mutaciones firmadas → SQLite CRUD
//   POST /mcp                      → MCP Streamable HTTP para agentes IA

import { generateKeyPairSync, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import {
    buildA2uiSurfaceMessages,
    createJwtUserAuthenticator,
    createPemSigner,
    createSduiGateway,
    signUserJwt,
    type SduiSessionScope,
    type SduiUserPrincipal,
} from "../../packages/sdui-server/src/index";

export type TaskRow = {
    id: string;
    userId: string;
    title: string;
    done: boolean;
    attachment?: string;
    createdAt: number;
};

export interface TaskRepo {
    list(userId: string): TaskRow[];
    create(userId: string, title: string, attachment?: string): TaskRow;
    update(userId: string, id: string, patch: { title?: string; done?: boolean }): TaskRow | null;
    remove(userId: string, id: string): boolean;
    close(): void;
}

/** Repositorio CRUD sobre SQLite nativo (bun:sqlite / node:sqlite) con fallback en memoria. */
export async function createTaskRepo(dbPath = ":memory:"): Promise<TaskRepo> {
    let db: {
        exec(sql: string): void;
        prepare(sql: string): {
            all(...p: unknown[]): unknown[];
            get(...p: unknown[]): unknown;
            run(...p: unknown[]): { changes?: number };
        };
        close(): void;
    } | null = null;

    try {
        const modName = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined"
            ? "bun:sqlite"
            : "node:sqlite";
        const mod = (await import(modName)) as {
            Database?: new (p: string) => NonNullable<typeof db>;
            DatabaseSync?: new (p: string) => NonNullable<typeof db>;
        };
        const Ctor = mod.Database ?? mod.DatabaseSync;
        if (Ctor) {
            db = new Ctor(dbPath);
            db.exec(`
                CREATE TABLE IF NOT EXISTS tasks (
                    id TEXT PRIMARY KEY,
                    user_id TEXT NOT NULL,
                    title TEXT NOT NULL,
                    done INTEGER NOT NULL DEFAULT 0,
                    attachment TEXT,
                    created_at INTEGER NOT NULL
                );
            `);
        }
    } catch {
        db = null;
    }

    if (db) {
        const sqlDb = db;
        const mapRow = (r: Record<string, unknown>): TaskRow => ({
            id: String(r.id),
            userId: String(r.user_id),
            title: String(r.title),
            done: Boolean(r.done),
            ...(typeof r.attachment === "string" ? { attachment: r.attachment } : {}),
            createdAt: Number(r.created_at),
        });
        return {
            list(userId) {
                const rows = sqlDb
                    .prepare("SELECT id, user_id, title, done, attachment, created_at FROM tasks WHERE user_id = ? ORDER BY created_at DESC")
                    .all(userId) as Record<string, unknown>[];
                return rows.map(mapRow);
            },
            create(userId, title, attachment) {
                const row: TaskRow = {
                    id: `t_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
                    userId,
                    title: title.trim(),
                    done: false,
                    ...(attachment ? { attachment } : {}),
                    createdAt: Date.now(),
                };
                sqlDb
                    .prepare("INSERT INTO tasks (id, user_id, title, done, attachment, created_at) VALUES (?, ?, ?, ?, ?, ?)")
                    .run(row.id, row.userId, row.title, 0, row.attachment ?? null, row.createdAt);
                return row;
            },
            update(userId, id, patch) {
                const cur = sqlDb
                    .prepare("SELECT id, user_id, title, done, attachment, created_at FROM tasks WHERE id = ? AND user_id = ?")
                    .get(id, userId) as Record<string, unknown> | undefined;
                if (!cur) return null;
                const nextTitle = patch.title !== undefined ? patch.title.trim() : String(cur.title);
                const nextDone = patch.done !== undefined ? (patch.done ? 1 : 0) : Number(cur.done);
                sqlDb
                    .prepare("UPDATE tasks SET title = ?, done = ? WHERE id = ? AND user_id = ?")
                    .run(nextTitle, nextDone, id, userId);
                return mapRow({ ...cur, title: nextTitle, done: nextDone });
            },
            remove(userId, id) {
                const r = sqlDb
                    .prepare("DELETE FROM tasks WHERE id = ? AND user_id = ?")
                    .run(id, userId);
                return (r?.changes ?? 0) > 0;
            },
            close() {
                sqlDb.close();
            },
        };
    }

    const rows = new Map<string, TaskRow>();
    return {
        list: (userId) => Array.from(rows.values()).filter((r) => r.userId === userId),
        create: (userId, title, attachment) => {
            const row: TaskRow = {
                id: `t_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
                userId,
                title: title.trim(),
                done: false,
                ...(attachment ? { attachment } : {}),
                createdAt: Date.now(),
            };
            rows.set(row.id, row);
            return row;
        },
        update: (userId, id, patch) => {
            const cur = rows.get(id);
            if (!cur || cur.userId !== userId) return null;
            const next: TaskRow = {
                ...cur,
                ...(patch.title !== undefined ? { title: patch.title.trim() } : {}),
                ...(patch.done !== undefined ? { done: patch.done } : {}),
            };
            rows.set(id, next);
            return next;
        },
        remove: (userId, id) => {
            const cur = rows.get(id);
            if (!cur || cur.userId !== userId) return false;
            return rows.delete(id);
        },
        close: () => { rows.clear(); },
    };
}

export function buildCrudHomeSurface(user: SduiUserPrincipal, tasks: TaskRow[]) {
    return buildA2uiSurfaceMessages({
        surfaceId: "home",
        dataModel: {
            user: user.userId,
            tasks,
            taskCount: tasks.length,
            form: { title: "" },
            status: `Sesión de ${user.userId} (${tasks.length} tareas)`,
        },
        components: [
            { id: "root", component: "Column", children: ["title", "status", "inputTitle", "btnAdd"] },
            { id: "title", component: "Text", variant: "h2", text: `Tareas de ${user.userId}` },
            { id: "status", component: "Text", text: { "@path": "/status" } },
            { id: "inputTitle", component: "TextField", label: "Nueva tarea", value: { "@path": "/form/title" } },
            {
                id: "btnAdd",
                component: "Button",
                child: "btnAddTxt",
                action: {
                    event: { name: "task.create", context: { title: { "@path": "/form/title" } } },
                    mutation: {
                        id: "create-task",
                        statusPath: "/mutations/create",
                        optimistic: { "/status": "Guardando tarea..." },
                    },
                },
            },
            { id: "btnAddTxt", component: "Text", text: "Agregar tarea" },
        ],
    });
}

export async function createCrudAppServer(opts?: {
    jwtSecret?: string;
    authToken?: string;
    corsOrigins?: string[] | "*";
    dbPath?: string;
    demoUsers?: Record<string, { password: string; tenantId?: string; roles?: string[] }>;
}) {
    const jwtSecret = opts?.jwtSecret ?? process.env.CRUD_JWT_SECRET ?? "elur-crud-demo-secret-change-in-prod";
    const controlAuthToken = opts?.authToken ?? process.env.ELUR_PUBLISH_TOKEN ?? "elur-crud-dev-control-token";
    const corsOrigins = opts?.corsOrigins ?? "*";
    const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
    const users = opts?.demoUsers ?? {
        juan: { password: "secret", tenantId: "acme", roles: ["user"] },
        maria: { password: "secret", tenantId: "acme", roles: ["user"] },
    };
    const repo = await createTaskRepo(opts?.dbPath ?? ":memory:");
    const { privateKey } = generateKeyPairSync("ed25519");
    const privPem = String(privateKey.export({ format: "pem", type: "pkcs8" }));
    const signer = await createPemSigner(privPem, "crud-app");
    const authenticateUser = createJwtUserAuthenticator({ secret: jwtSecret });

    const gateway = createSduiGateway({
        appId: "com.elur.crudai",
        signer,
        requireSig: true,
        authToken: controlAuthToken,
        authenticateUser,
        requireUserAuth: true,
        corsOrigins,
    });

    const publishUserTasks = async (user: SduiUserPrincipal) => {
        const tasks = repo.list(user.userId);
        const scope: SduiSessionScope = {
            userId: user.userId,
            ...(user.tenantId ? { tenantId: user.tenantId } : {}),
        };
        await gateway.publishDataPatch(
            "home",
            {
                "/tasks": tasks,
                "/taskCount": tasks.length,
                "/form/title": "",
                "/status": `Sesión de ${user.userId} (${tasks.length} tareas)`,
            },
            { scope },
        );
    };

    gateway.onAction("a2ui.action", async ({ action, user }) => {
        if (!user) return;
        const p = action.payload ?? {};
        const name = String(p.name ?? "");
        const ctx = (p.context && typeof p.context === "object"
            ? p.context : p) as Record<string, unknown>;
        if (name === "task.create" && typeof ctx.title === "string" && ctx.title.trim()) {
            repo.create(user.userId, ctx.title);
            await publishUserTasks(user);
        } else if (name === "task.toggle" && typeof ctx.id === "string") {
            const cur = repo.list(user.userId).find((t) => t.id === ctx.id);
            if (cur) {
                repo.update(user.userId, ctx.id, { done: !cur.done });
                await publishUserTasks(user);
            }
        } else if (name === "task.delete" && typeof ctx.id === "string") {
            repo.remove(user.userId, ctx.id);
            await publishUserTasks(user);
        }
    });

    const corsHdrs = (req?: Request): Record<string, string> => {
        const base: Record<string, string> = {
            "access-control-allow-methods": "GET, POST, PATCH, DELETE, OPTIONS",
            "access-control-allow-headers": "content-type, authorization",
        };
        if (corsOrigins === "*") {
            return { ...base, "access-control-allow-origin": "*" };
        }
        const origin = req?.headers.get("origin");
        if (origin && corsOrigins.includes(origin)) {
            return { ...base, "access-control-allow-origin": origin, vary: "Origin" };
        }
        return base;
    };

    const json = (status: number, body: unknown, req?: Request) =>
        new Response(JSON.stringify(body), {
            status,
            headers: {
                "content-type": "application/json; charset=utf-8",
                ...corsHdrs(req),
            },
        });

    const passwordMatches = (expected: string, provided: string): boolean => {
        const a = Buffer.from(expected, "utf8");
        const b = Buffer.from(provided, "utf8");
        return a.length === b.length && timingSafeEqual(a, b);
    };

    const fetchHandler = async (req: Request): Promise<Response> => {
        if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHdrs(req) });
        const url = new URL(req.url);
        const p = url.pathname;

        // 1. Login normal (usuario + contraseña → JWT + siembra superficie aislada del usuario)
        if (req.method === "POST" && p === "/api/login") {
            let body: { username?: unknown; password?: unknown };
            try {
                body = (await req.json()) as { username?: unknown; password?: unknown };
            } catch {
                return json(400, { ok: false, error: "JSON inválido" }, req);
            }
            const username = typeof body?.username === "string" ? body.username : "";
            const password = typeof body?.password === "string" ? body.password : "";
            const u = username && Object.prototype.hasOwnProperty.call(users, username) ? users[username] : undefined;
            if (!u || !passwordMatches(u.password, password)) {
                return json(401, { ok: false, error: "credenciales inválidas" }, req);
            }
            const principal: SduiUserPrincipal = {
                userId: username,
                ...(u.tenantId ? { tenantId: u.tenantId } : {}),
                ...(u.roles ? { roles: u.roles } : {}),
            };
            const token = await signUserJwt(
                { sub: principal.userId, tenantId: principal.tenantId, roles: principal.roles },
                jwtSecret,
                { expiresInSec: 3600 },
            );
            const scope: SduiSessionScope = {
                userId: principal.userId,
                ...(principal.tenantId ? { tenantId: principal.tenantId } : {}),
            };
            await gateway.publishA2ui("home", buildCrudHomeSurface(principal, repo.list(principal.userId)), {
                append: false,
                scope,
            });
            return json(200, { ok: true, token, user: principal });
        }

        // 2. REST CRUD autenticado (/api/tasks y /api/upload)
        if (p.startsWith("/api/")) {
            const user = await authenticateUser(req);
            if (!user) return json(401, { ok: false, error: "no autenticado" });

            if (req.method === "GET" && p === "/api/tasks") {
                return json(200, { ok: true, tasks: repo.list(user.userId) });
            }
            if (req.method === "POST" && p === "/api/tasks") {
                const body = (await req.json()) as { title?: string; attachment?: string };
                if (!body.title?.trim()) return json(400, { ok: false, error: "title requerido" });
                const task = repo.create(user.userId, body.title, body.attachment);
                await publishUserTasks(user);
                return json(201, { ok: true, task });
            }
            if (p.startsWith("/api/tasks/")) {
                const id = decodeURIComponent(p.slice("/api/tasks/".length));
                if (req.method === "PATCH") {
                    const body = (await req.json()) as { title?: string; done?: boolean };
                    const task = repo.update(user.userId, id, body);
                    if (!task) return json(404, { ok: false, error: "tarea no encontrada" });
                    await publishUserTasks(user);
                    return json(200, { ok: true, task });
                }
                if (req.method === "DELETE") {
                    const removed = repo.remove(user.userId, id);
                    if (!removed) return json(404, { ok: false, error: "tarea no encontrada" });
                    await publishUserTasks(user);
                    return json(200, { ok: true, deleted: id });
                }
            }
            if (req.method === "POST" && p === "/api/upload") {
                const ct = req.headers.get("content-type") ?? "";
                if (!ct.includes("multipart/form-data")) {
                    return json(400, { ok: false, error: "se esperaba multipart/form-data" }, req);
                }
                const cl = Number(req.headers.get("content-length") ?? "0");
                if (Number.isFinite(cl) && cl > MAX_UPLOAD_BYTES) {
                    return json(413, { ok: false, error: "archivo supera el límite de 10 MiB" }, req);
                }
                let total = 0;
                if (req.body) {
                    const reader = req.body.getReader();
                    while (true) {
                        const { done, value } = await reader.read();
                        if (done) break;
                        total += value.byteLength;
                        if (total > MAX_UPLOAD_BYTES) {
                            await reader.cancel();
                            return json(413, { ok: false, error: "archivo supera el límite de 10 MiB" }, req);
                        }
                    }
                } else {
                    const bytes = new Uint8Array(await req.arrayBuffer());
                    if (bytes.byteLength > MAX_UPLOAD_BYTES) {
                        return json(413, { ok: false, error: "archivo supera el límite de 10 MiB" }, req);
                    }
                    total = bytes.byteLength;
                }
                return json(200, {
                    ok: true,
                    userId: user.userId,
                    contentType: ct,
                    bytes: total,
                }, req);
            }
            return json(404, { ok: false, error: "ruta /api no encontrada" });
        }

        // 3. Data Plane & Control Plane SDUI/A2UI + MCP
        return gateway.fetch(req);
    };

    return {
        fetch: fetchHandler,
        gateway,
        repo,
        close: () => repo.close(),
    };
}

// Arranque directo si se ejecuta como script principal
const isMain = typeof process !== "undefined" &&
    process.argv[1]?.endsWith("examples/crud-ai/server.ts");
if (isMain) {
    const port = Number(process.env.PORT ?? "8471");
    const app = await createCrudAppServer({ dbPath: process.env.CRUD_DB ?? ":memory:" });
    createServer(async (req, res) => {
        const chunks: Buffer[] = [];
        if (req.method !== "GET" && req.method !== "HEAD") {
            for await (const c of req) chunks.push(typeof c === "string" ? Buffer.from(c) : c);
        }
        const headers = new Headers();
        for (const [k, v] of Object.entries(req.headers)) {
            if (typeof v === "string") headers.set(k, v);
        }
        const webReq = new Request(`http://${req.headers.host ?? `127.0.0.1:${port}`}${req.url ?? "/"}`, {
            method: req.method ?? "GET",
            headers,
            ...(chunks.length > 0 ? { body: Buffer.concat(chunks) } : {}),
        });
        const webRes = await app.fetch(webReq);
        const outHdrs: Record<string, string> = {};
        webRes.headers.forEach((v, k) => { outHdrs[k] = v; });
        res.writeHead(webRes.status, outHdrs);
        if (!webRes.body) { res.end(); return; }
        const reader = webRes.body.getReader();
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            res.write(value);
        }
        res.end();
    }).listen(port, "127.0.0.1", () => {
        console.log(`[crud-ai] http://127.0.0.1:${port} (login demo: juan/secret, maria/secret)`);
    });
}
