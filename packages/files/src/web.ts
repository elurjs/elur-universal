// @elurjs/files/web — binding Web del módulo "files" sobre `<input type="file">`.

import { registerWebModule } from "@elurjs/universal/native";
import { FILES_MODULE, pickFilesViaDom, type PickFileSource } from "./index";

export function registerFilesWebModule(): void {
    registerWebModule({
        name: FILES_MODULE,
        onCommand(_callId, command, argsJson, reply) {
            if (command !== "pick") {
                reply.err("unsupported", `comando files desconocido: ${command}`);
                return;
            }
            const doc = (globalThis as { document?: Document }).document;
            if (!doc || typeof doc.createElement !== "function") {
                reply.ok(JSON.stringify({ canceled: true, files: [] }));
                return;
            }
            const args = (argsJson ? JSON.parse(argsJson) : {}) as {
                accept?: string[];
                multiple?: boolean;
                source?: PickFileSource;
                includeBase64?: boolean;
                maxBytes?: number;
            };
            pickFilesViaDom(doc, {
                accept: Array.isArray(args.accept) ? args.accept : undefined,
                multiple: args.multiple === true,
                source: args.source,
                includeBase64: args.includeBase64 !== false,
                maxBytes: typeof args.maxBytes === "number" ? args.maxBytes : undefined,
            }).then(
                (out) => reply.ok(JSON.stringify(out)),
                (err) => reply.err("internal", err instanceof Error ? err.message : String(err)),
            );
        },
    });
}

registerFilesWebModule();
