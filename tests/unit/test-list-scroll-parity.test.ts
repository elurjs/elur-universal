// @vitest-environment jsdom
import { describe, it, expect, afterEach } from "vitest";
import {
    signal,
    ui,
    repeat,
    createNodeRef,
    createForm,
    useField,
    required,
    email,
    createModal,
    createToast,
    createTabs,
    createPinInput,
    createRouter,
    createScreenHost,
    defineRoutes,
    createEmbeddedHost,
} from "../../src";
import { renderIR } from "../../src/backends/web";
import { renderTestScreen } from "../../src/testing";

describe("P1.1 / P1.2 / P1.6 + correcciones de capa de aplicación", () => {
    afterEach(() => {
        delete (globalThis as Record<string, unknown>).ElurBridge;
    });

    it("createForm / useField consumen el envelope real de <text-input> y <switch> e ignoran origin=program", async () => {
        let submitted: Record<string, unknown> | null = null;
        const form = createForm(
            { email: "", terms: false },
            {
                validateOn: "input",
                validators: {
                    email: [required("Requerido"), email("Inválido")],
                },
            },
        );
        const emailField = useField(form, "email");
        const termsField = useField(form, "terms");

        const screen = renderTestScreen(ui`
            <column>
                <text-input
                    role="textbox"
                    value=${emailField.value}
                    @input=${emailField.onInput}
                />
                <switch
                    variant="checkbox"
                    checked=${termsField.value}
                    @change=${termsField.onChange}
                />
            </column>
        `);

        const inputNode = screen.byRole("textbox")[0];
        const switchNode = screen.find((n) => n.type === "switch")!;

        screen.fire.input(inputNode, "mal-correo");
        expect(emailField.value.value).toBe("mal-correo");
        expect(emailField.error.value).toBe("Inválido");

        // Un eco programático de Android/Linux no debe pisar el valor del usuario.
        emailField.onInput({
            origin: "program",
            data: { text: "eco-programatico", composing: false },
        });
        expect(emailField.value.value).toBe("mal-correo");

        screen.fire.input(inputNode, "ana@elur.dev");
        expect(emailField.value.value).toBe("ana@elur.dev");
        expect(emailField.error.value).toBeNull();

        screen.fire.change(switchNode, true);
        expect(termsField.value.value).toBe(true);

        const ok = await form.handleSubmit((vals) => { submitted = vals; })();
        expect(ok).toBe(true);
        expect(submitted).toEqual({ email: "ana@elur.dev", terms: true });
        screen.unmount();
    });

    it("endReached dispara una vez por tamaño de contenido y re-arma cuando crece ch", () => {
        const calls: Array<{ y?: number; ch?: number; distanceFromEnd?: number }> = [];
        const items = signal(["a", "b", "c"]);
        const screen = renderTestScreen(ui`
            <scroll-view
                endReachedThreshold=${0.8}
                @endReached=${(ev: { data: { y?: number; ch?: number; distanceFromEnd?: number } }) => {
                    calls.push(ev.data);
                }}
            >
                ${repeat({ items, key: (x) => x, render: (x) => ui`<text>${x}</text>` })}
            </scroll-view>
        `, { strictProps: true, strictEvents: true });

        const scroller = screen.find((n) => n.type === "scroll-view")!;
        screen.fire.custom(scroller, "scroll", { y: 200, vh: 300, ch: 1000 });
        expect(calls.length).toBe(0);

        screen.fire.custom(scroller, "scroll", { y: 520, vh: 300, ch: 1000 });
        expect(calls.length).toBe(1);
        expect(calls[0]).toEqual({ y: 520, ch: 1000, distanceFromEnd: 180 });

        // Mismo ch dentro de la zona: no vuelve a disparar en bucle.
        screen.fire.custom(scroller, "scroll", { y: 650, vh: 300, ch: 1000 });
        expect(calls.length).toBe(1);

        // Crece el contenido tras paginar: re-arma automáticamente.
        screen.fire.custom(scroller, "scroll", { y: 1350, vh: 300, ch: 2000 });
        expect(calls.length).toBe(2);
        expect(calls[1]?.ch).toBe(2000);
        screen.unmount();
    });

    it("web backend: switch variant/mixed, scroll {y,x,vh,vw,ch,cw}, refreshing/@refresh y horizontal+inverted", () => {
        const container = document.createElement("div");
        const refreshing = signal(true);
        let refreshed = 0;
        let lastScroll: Record<string, unknown> | null = null;
        const { document: doc, signals, handlers } = ui`
            <scroll-view
                horizontal=${true}
                inverted=${true}
                paging=${true}
                refreshing=${refreshing}
                @refresh=${() => { refreshed++; }}
                @scroll=${(ev: { data: Record<string, unknown> }) => { lastScroll = ev.data; }}
            >
                <switch variant="radio" checked=${true} />
                <switch variant="checkbox" checked=${"mixed"} />
            </scroll-view>
        `;
        const app = renderIR({ container, ir: doc, signals, handlers });
        const scroller = container.querySelector('[data-elur-type="scroll-view"]') as HTMLElement;
        expect(scroller.getAttribute("data-elur-refreshing")).toBe("true");
        expect(scroller.style.flexDirection).toBe("row-reverse");
        expect(scroller.style.scrollSnapType).toBe("both mandatory");

        const inputs = container.querySelectorAll("input");
        expect((inputs[0] as HTMLInputElement).type).toBe("radio");
        expect(inputs[0].getAttribute("role")).toBe("radio");
        expect((inputs[1] as HTMLInputElement).type).toBe("checkbox");
        expect((inputs[1] as HTMLInputElement).indeterminate).toBe(true);

        scroller.dispatchEvent(new CustomEvent("elur:refresh"));
        expect(refreshed).toBe(1);

        scroller.dispatchEvent(new Event("scroll"));
        expect(lastScroll).toMatchObject({
            y: 0, x: 0, vh: 0, vw: 0, ch: 0, cw: 0,
        });

        refreshing.value = false;
        app.unmount();
    });

    it("NodeRef.measureInWindow nativo flushea ops pendientes y resuelve vía módulo ui, y overlays notifican setBackIntercept + Promise result", async () => {
        const flushedFrames: number[] = [];
        const commands: Array<{ module: string; command: string; args: Record<string, unknown> }> = [];
        let hostDispatch: ((name: string, payload?: string) => void) | null = null;

        (globalThis as Record<string, unknown>).ElurBridge = {
            engine: "quickjs-ng",
            platform: "linux",
            bridgeAbi: 1,
            threadModel: "S",
            flush(json: string) {
                const parsed = JSON.parse(json) as { frame: number };
                flushedFrames.push(parsed.frame);
            },
            callCommand(callId: number, mod: string, cmd: string, argsJson: string) {
                const args = JSON.parse(argsJson) as Record<string, unknown>;
                commands.push({ module: mod, command: cmd, args });
                queueMicrotask(() => {
                    const data = cmd === "measureInWindow"
                        ? { x: 16, y: 42, width: 220, height: 54 }
                        : {};
                    hostDispatch?.("__elur_module_result", JSON.stringify({
                        callId, ok: true, data,
                    }));
                });
            },
        };

        const handlers: Record<string, (e?: unknown) => void> = {};
        const host = createEmbeddedHost(handlers);
        hostDispatch = (name, payload) => host.dispatchEvent(name, payload);

        const targetRef = createNodeRef();
        const routes = defineRoutes([{
            path: "/",
            component: async () => ({
                default: () => ui`<column><button ref=${targetRef}><text>Abrir</text></button></column>`,
            }),
        }]);
        const router = createRouter({ routes });
        const screenHost = createScreenHost({
            router,
            routes,
            emit: host.emit,
            handlers,
            onBackInterceptChange: host.setBackIntercept,
        });

        await router.push("/");
        await screenHost.settled();

        // Sin host.flush() manual previo: measureInWindow fuerza flush antes de medir.
        const rect = await targetRef.measureInWindow();
        expect(flushedFrames.length).toBeGreaterThan(0);
        expect(rect).toEqual({ x: 16, y: 42, width: 220, height: 54 });

        const modal = createModal<string>(({ close }) => ui`
            <button @press=${() => close("aceptado")}><text>Confirmar</text></button>
        `);
        const resultPromise = modal.open();
        expect(commands.some((c) => c.module === "ui" && c.command === "setBackIntercept" && c.args.active === true)).toBe(true);

        modal.close("aceptado");
        await expect(resultPromise).resolves.toBe("aceptado");
        expect(commands.some((c) => c.module === "ui" && c.command === "setBackIntercept" && c.args.active === false)).toBe(true);

        let toastActed = false;
        const toast = createToast("Eliminado", {
            duration: 0,
            action: { label: "Deshacer", onPress: () => { toastActed = true; } },
        });
        host.flush();
        const undoHandler = Object.keys(handlers).find((k) => k !== "__elur_sct:1");
        expect(undoHandler).toBeDefined();
        toast.close();
        void toastActed;

        screenHost.dispose();
        host.close();
    });

    it("createTabs soporta navegación por teclado y createPinInput ignora origin=program", () => {
        const tabs = createTabs({
            items: [
                { id: "uno", label: "Uno" },
                { id: "dos", label: "Dos" },
                { id: "tres", label: "Tres" },
            ],
        });
        const s1 = renderTestScreen(tabs.render());
        const tabButtons = s1.byRole("tab");
        s1.fire.custom(tabButtons[0], "key", { key: "ArrowRight" });
        expect(tabs.value.value).toBe("dos");
        s1.fire.custom(tabButtons[1], "key", { key: "End" });
        expect(tabs.value.value).toBe("tres");
        s1.fire.custom(tabButtons[2], "key", { key: "Home" });
        expect(tabs.value.value).toBe("uno");
        s1.unmount();

        const pin = createPinInput({ length: 4 });
        const s2 = renderTestScreen(pin.render());
        const boxes = s2.findAll((n) => n.type === "text-input");
        // Eco programático ignorado:
        const h = boxes[0].events.input;
        s2.handlers[h]({ origin: "program", data: { text: "9", composing: false } });
        expect(pin.value.value).toBe("");
        // Pegado completo:
        s2.fire.input(boxes[0], "4821");
        expect(pin.value.value).toBe("4821");
        s2.unmount();
    });
});
