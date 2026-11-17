// Paridad QuickJS-ng / Hermes — Fase 2 (onMount, onEnter, onLeave, appState,
// loader universal, error boundary y snapshot de tabs).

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

const log = [];
const routes = defineRoutes([
    {
        path: "/",
        component: async () => ({
            default: () => {
                onMount(() => {
                    log.push("home:mount");
                    return () => log.push("home:unmount");
                });
                onEnter(() => log.push("home:enter"));
                onLeave(() => log.push("home:leave"));
                return ui`<text>Home</text>`;
            },
        }),
    },
    {
        path: "/sub",
        loader: async () => ({ saludo: "CargadoUniversal" }),
        component: async () => ({
            default: (ctx) => {
                onMount(() => {
                    log.push("sub:mount:" + ctx.data.saludo);
                    return () => log.push("sub:unmount");
                });
                onEnter(() => log.push("sub:enter"));
                onLeave(() => log.push("sub:leave"));
                return ui`<text>${ctx.data.saludo}</text>`;
            },
        }),
    },
]);

const router = createRouter({ routes });
const host = createScreenHost({
    router,
    routes,
    emit: () => {},
    handlers: {},
});

router.push("/").then(() => host.settled()).then(() => {
    check(log.join(",") === "home:mount,home:enter", "onMount + onEnter en /");
    return router.push("/sub");
}).then(() => host.settled()).then(() => {
    check(
        log.join(",") === "home:mount,home:enter,home:leave,sub:mount:CargadoUniversal,sub:enter",
        "onLeave en / y loader + onMount + onEnter en /sub",
    );
    return router.back();
}).then(() => host.settled()).then(() => {
    check(
        log.join(",") === "home:mount,home:enter,home:leave,sub:mount:CargadoUniversal,sub:enter,sub:leave,sub:unmount,home:enter",
        "onLeave + unmount en /sub y re-onEnter en /",
    );
    setAppState("background");
    check(appState.value === "background", "appState background");
    setAppState("active");
    check(appState.value === "active", "appState active");
    host.dispose();
    print(`PARITY-END lifecycle-forms-data passed=${passed} failed=${failed}`);
    if (failed > 0) throw new Error("lifecycle-forms-data failed");
});
