// examples/crud-ai/client.ts — Pantalla híbrida cliente que demuestra:
// 1) `useQuery` + `useMutation` con actualización optimista y rollback
// 2) `ElurFormData` + `ElurFile` para subida `multipart/form-data`
// 3) Consumo del API autenticado por JWT (compatible con `@elurjs/secure-storage`)

import {
    createQueryClient,
    ElurFile,
    ElurFormData,
    universalFetch,
    useMutation,
    useQuery,
} from "../../src/index";
import type { TaskRow } from "./server";

export function createTasksController(baseUrl: string, getToken: () => string | null) {
    const client = createQueryClient({ staleTimeMs: 5_000, retry: 1 });
    const authHeaders = (): Record<string, string> => {
        const tok = getToken();
        return tok ? { authorization: `Bearer ${tok}` } : {};
    };

    const tasksQuery = useQuery<TaskRow[]>({
        client,
        key: ["tasks"],
        enabled: () => Boolean(getToken()),
        queryFn: async ({ signal }) => {
            const r = await universalFetch(`${baseUrl}/api/tasks`, {
                headers: authHeaders(),
                signal,
            });
            if (!r.ok) throw new Error(`HTTP ${r.status}`);
            const data = (await r.json()) as { tasks: TaskRow[] };
            return data.tasks;
        },
    });

    const createTask = useMutation<TaskRow, { title: string }, { prev: TaskRow[] | undefined }>({
        client,
        mutationFn: async ({ title }) => {
            const r = await universalFetch(`${baseUrl}/api/tasks`, {
                method: "POST",
                headers: { "content-type": "application/json", ...authHeaders() },
                body: JSON.stringify({ title }),
            });
            if (!r.ok) throw new Error(`HTTP ${r.status}`);
            const data = (await r.json()) as { task: TaskRow };
            return data.task;
        },
        onMutate: ({ title }) => {
            const prev = client.getQueryData<TaskRow[]>(["tasks"]);
            const optimistic: TaskRow = {
                id: `optimistic_${Date.now()}`,
                userId: "me",
                title,
                done: false,
                createdAt: Date.now(),
            };
            client.setQueryData<TaskRow[]>(["tasks"], [optimistic, ...(prev ?? [])]);
            return { prev };
        },
        onError: (_err, _vars, ctx) => {
            if (ctx?.prev !== undefined) client.setQueryData(["tasks"], ctx.prev);
        },
        invalidateKeys: [["tasks"]],
    });

    const uploadAttachment = useMutation<{ bytes: number; contentType: string }, { name: string; bytes: Uint8Array; mimeType: string }>({
        client,
        mutationFn: async ({ name, bytes, mimeType }) => {
            const form = new ElurFormData();
            form.append("file", new ElurFile([bytes], name, { type: mimeType }));
            const r = await universalFetch(`${baseUrl}/api/upload`, {
                method: "POST",
                headers: authHeaders(),
                body: form,
            });
            if (!r.ok) throw new Error(`HTTP ${r.status}`);
            return (await r.json()) as { bytes: number; contentType: string };
        },
    });

    return { client, tasksQuery, createTask, uploadAttachment };
}
