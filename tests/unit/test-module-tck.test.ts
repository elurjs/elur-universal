// ADR-0095 §18 — carril TCK-módulos: runModuleTck certifica un host
// como module-capable. Aquí corre contra el runtime web local con la
// impl de referencia (createTckModuleImpl); en Android corre contra
// ModuleRegistry + ElurTckModule.kt por el wire real.
import { describe, expect, it } from "vitest";
import {
    createTckModuleImpl,
    runModuleTck,
    TCK_MODULE,
    tckModuleDef,
} from "../../src/native/tck";
import {
    createWebModuleRuntime,
    registerWebModule,
    unregisterWebModule,
} from "../../src/native/webModule";

describe("TCK-módulos — def canónico (ADR-0095)", () => {
    it("el def valida y declara todas las primitivas del contrato", () => {
        expect(tckModuleDef.name).toBe(TCK_MODULE);
        expect(tckModuleDef.commands!.echo).toBeDefined();
        expect(tckModuleDef.commands!.slow.threading).toBe("worker");
        expect(tckModuleDef.events!.tick.class).toBe("discrete");
        expect(tckModuleDef.events!.frame.class).toBe("continuous");
        expect(tckModuleDef.hostObjects!.probe).toBeDefined();
        expect(tckModuleDef.permissions![0].id).toBe("tck-perm");
    });
});

describe("TCK-módulos — carril sobre runtime web (ADR-0095)", () => {
    it("impl conforme pasa el checklist completo", async () => {
        registerWebModule(createTckModuleImpl());
        const rt = createWebModuleRuntime();
        const rep = await runModuleTck(rt);
        const failed = rep.checks.filter((c) => !c.ok);
        expect(failed).toEqual([]);
        expect(rep.ok).toBe(true);
        expect(rep.passed).toBe(rep.checks.length);
        expect(rep.hello?.platform).toBe("web");
        unregisterWebModule(TCK_MODULE);
    });

    it("host sin el módulo → report failed, no excepción", async () => {
        unregisterWebModule(TCK_MODULE);
        const rt = createWebModuleRuntime();
        const rep = await runModuleTck(rt);
        expect(rep.ok).toBe(false);
        // Falla la negociación required + marca el sentinel del ghost.
        expect(rep.checks[0].ok).toBe(false);
        expect(rep.checks[1].ok).toBe(true);
    });

    it("impl no conforme (echo no responde spec) → check marcado", async () => {
        registerWebModule({
            name: TCK_MODULE,
            onCommand(_id, command, _a, reply) {
                // impl tramposa: echo devuelve el campo equivocado
                if (command === "echo") reply.ok('{"pong":null}');
                else reply.err("internal", "x");
            },
        });
        const rt = createWebModuleRuntime();
        const rep = await runModuleTck(rt);
        expect(rep.ok).toBe(false);
        expect(rep.checks.some((c) => c.name.startsWith("echo") && !c.ok))
            .toBe(true);
        unregisterWebModule(TCK_MODULE);
    });
});
