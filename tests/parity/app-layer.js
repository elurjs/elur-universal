// Paridad QuickJS-ng / Hermes — capa de aplicación completa (ADR-0195..0216):
// forms sobre envelope real + ignore origin=program, provide/inject, store,
// overlays (Modal Promise + setBackIntercept), primitivas headless (Tabs,
// PinInput, Pagination), renderTestScreen, NodeRef.measureInWindow nativo y
// endReached en el reconciliador.

let passed = 0;
let failed = 0;
function check(cond, msg) {
    if (cond) {
        passed++;
    } else {
        failed++;
        print("FAIL: " + msg);
    }
}

// 1. Formularios sobre envelope real de <text-input> y <switch> en renderTestScreen
const form = createForm(
    { correo: "", acepto: false },
    {
        validateOn: "input",
        validators: {
            correo: [required("Requerido"), email("Inválido")],
        },
    },
);
const correoF = useField(form, "correo");
const aceptoF = useField(form, "acepto");
const formScreen = renderTestScreen(ui`
    <column>
        <text-input role="textbox" value=${correoF.value} @input=${correoF.onInput} />
        <switch variant="checkbox" checked=${aceptoF.value} @change=${aceptoF.onChange} />
    </column>
`, { strictProps: true, strictEvents: true });
const inputNode = formScreen.byRole("textbox")[0];
const switchNode = formScreen.find((n) => n.type === "switch");

formScreen.fire.input(inputNode, "invalido");
check(correoF.value.value === "invalido", "form lee data.text real");
check(correoF.error.value === "Inválido", "form valida email en input");

correoF.onInput({ origin: "program", data: { text: "eco", composing: false } });
check(correoF.value.value === "invalido", "form ignora eco origin=program");

formScreen.fire.input(inputNode, "dev@elur.dev");
formScreen.fire.change(switchNode, true);
check(correoF.error.value === null && aceptoF.value.value === true, "form válido con checkbox");
formScreen.unmount();

// 2. Primitivas headless DOM-free (Tabs con teclado, PinInput, Pagination)
const tabs = createTabs({
    items: [
        { id: "a", label: "Uno" },
        { id: "b", label: "Dos" },
        { id: "c", label: "Tres" },
    ],
});
const tabScreen = renderTestScreen(tabs.render());
const tabBtns = tabScreen.byRole("tab");
tabScreen.fire.custom(tabBtns[0], "key", { key: "ArrowRight" });
check(tabs.value.value === "b", "Tabs ArrowRight selecciona b");
tabScreen.fire.custom(tabBtns[1], "key", { key: "End" });
check(tabs.value.value === "c", "Tabs End selecciona c");
tabScreen.unmount();

const pin = createPinInput({ length: 4 });
const pinScreen = renderTestScreen(pin.render());
const pinBoxes = pinScreen.findAll((n) => n.type === "text-input");
pinScreen.handlers[pinBoxes[0].events.input]({
    origin: "program",
    data: { text: "7", composing: false },
});
check(pin.value.value === "", "PinInput ignora origin=program");
pinScreen.fire.input(pinBoxes[0], "9135");
check(pin.value.value === "9135", "PinInput pegado completo");
pinScreen.unmount();

const pager = createPagination({ pageCount: 8, windowSize: 3 });
const pagerScreen = renderTestScreen(pager.render());
pager.goTo(7);
check(pager.page.value === 7, "Pagination goTo(7)");
check(pagerScreen.byLabel("Página 7")[0].semantics.selected === true, "Pagination actualiza región reactiva");
pagerScreen.unmount();

// 3. endReached + endReachedThreshold en reconciliador
let endCalls = 0;
const items = signal(["1", "2"]);
const scrollScreen = renderTestScreen(ui`
    <scroll-view endReachedThreshold=${0.8} @endReached=${() => { endCalls++; }}>
        ${repeat({ items, key: (x) => x, render: (x) => ui`<text>${x}</text>` })}
    </scroll-view>
`, { strictProps: true, strictEvents: true });
const scroller = scrollScreen.find((n) => n.type === "scroll-view");
scrollScreen.fire.custom(scroller, "scroll", { y: 100, vh: 200, ch: 1000 });
check(endCalls === 0, "endReached no dispara antes del umbral");
scrollScreen.fire.custom(scroller, "scroll", { y: 650, vh: 200, ch: 1000 });
scrollScreen.fire.custom(scroller, "scroll", { y: 700, vh: 200, ch: 1000 });
check(endCalls === 1, "endReached dispara una sola vez por ch");
scrollScreen.fire.custom(scroller, "scroll", { y: 1500, vh: 200, ch: 2000 });
check(endCalls === 2, "endReached re-arma cuando ch crece");
scrollScreen.unmount();

// 4. Store + Context + Overlays + NodeRef.measureInWindow nativo
const ThemeKey = createInjectionKey("theme");
const counterStore = createStore(
    { count: 10 },
    { actions: (s) => ({ add(n) { s.count.value += n; } }) },
);
counterStore.add(5);
check(counterStore.count.value === 15, "createStore funciona en motor embebido");

const backCalls = [];
let hostDispatch = null;
globalThis.ElurBridge = {
    engine: "quickjs-ng",
    platform: "linux",
    bridgeAbi: 1,
    threadModel: "S",
    flush() {},
    callCommand(callId, mod, cmd, argsJson) {
        const args = JSON.parse(argsJson);
        if (mod === "ui" && cmd === "setBackIntercept") {
            backCalls.push(Boolean(args.active));
        }
        Promise.resolve().then(() => {
            const data = mod === "ui" && cmd === "measureInWindow"
                ? { x: 24, y: 64, width: 160, height: 44 }
                : {};
            if (hostDispatch) {
                hostDispatch("__elur_module_result", JSON.stringify({
                    callId, ok: true, data,
                }));
            }
        });
    },
};

const handlers = {};
const eHost = createEmbeddedHost(handlers);
hostDispatch = (name, payload) => eHost.dispatchEvent(name, payload);
const parityOps = [];
const btnRef = createNodeRef();
let injectedVal = "";

const routes = defineRoutes([
    {
        path: "/",
        component: async () => ({
            default: () => {
                provide(ThemeKey, "atlantico");
                injectedVal = inject(ThemeKey);
                return ui`<column><button ref=${btnRef}><text>Medir</text></button></column>`;
            },
        }),
    },
]);
const router = createRouter({ routes });
const sHost = createScreenHost({
    router,
    routes,
    emit: (op) => { parityOps.push(op); eHost.emit(op); },
    handlers,
    onBackInterceptChange: eHost.setBackIntercept,
});

router.push("/")
    .then(() => sHost.settled())
    .then(() => {
        check(injectedVal === "atlantico", "provide/inject en ScreenHost embebido");
        return btnRef.measureInWindow();
    })
    .then((rect) => {
        check(rect.width === 160 && rect.height === 44 && rect.x === 24, "NodeRef.measureInWindow nativo");
        const modal = createModal(({ close }) => ui`<button @press=${() => close("ok")}><text>OK</text></button>`);
        const p = modal.open();
        check(backCalls.indexOf(true) >= 0, "modal activa setBackIntercept(true)");
        modal.close("ok");
        return p;
    })
    .then((res) => {
        check(res === "ok", "ModalController.open resuelve con resultado");
        check(backCalls[backCalls.length - 1] === false, "modal desactiva setBackIntercept(false)");

        const sheet = createBottomSheet(() => ui`<text>Sheet</text>`, { closeThreshold: 96 });
        sheet.open();
        const panOp = parityOps.filter((o) => o.op === "attach-event" && o.event === "pan").pop();
        check(!!panOp, "bottom sheet emite attach-event pan (drag)");
        handlers[panOp.handler]({ data: { phase: "move", x: 0, y: 0, dx: 0, dy: 40 } });
        check(
            parityOps.some((o) => o.op === "update-style" && o.id === panOp.id && o.style.translateY === 40),
            "bottom sheet drag traslada translateY",
        );
        handlers[panOp.handler]({ data: { phase: "end", x: 0, y: 0, dx: 0, dy: 150 } });
        check(sheet.isOpen.value === false, "bottom sheet cierra al superar closeThreshold");

        const pop = createAnchoredPopover(() => ui`<text>pop</text>`, {
            anchor: { x: 1, y: 2, width: 3, height: 4 },
            placement: "bottom",
        });
        pop.open();
        return Promise.resolve().then(() => Promise.resolve()).then(() => {
            check(pop.isOpen.value === true, "anchored popover abre tras medir ancla");
            check(
                parityOps.some((o) => o.op === "update-style" && o.style.top === 14 && o.style.left === 1),
                "anchored popover posiciona bajo el ancla",
            );
            pop.close();
            check(pop.isOpen.value === false, "anchored popover cierra");
        });
    })
    .then(() => {
        sHost.dispose();
        eHost.close();
        delete globalThis.ElurBridge;
        print(`PARITY-END app-layer passed=${passed} failed=${failed}`);
        if (failed > 0) throw new Error("app-layer failed");
    });
