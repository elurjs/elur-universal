// Paridad QuickJS-ng / Hermes — @elurjs/core 4.0.5 (createScope, Owner,
// onCleanup en filas repeat() y Computed perezoso en listas nativas).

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

const s = signal(1);
let effectCount = 0;
let scopeCleaned = 0;
const sc = createScope();
sc.run(() => {
    check(getCurrentOwner() === sc.owner, "getCurrentOwner === sc.owner");
    onCleanup(() => { scopeCleaned++; });
    effect(() => {
        s.value;
        effectCount++;
    });
});
check(effectCount === 1, "effect inicial en createScope");
s.value = 2;
check(effectCount === 2, "effect tras cambio en createScope");
sc.dispose();
check(scopeCleaned === 1, "onCleanup disparado en scope.dispose()");
s.value = 3;
check(effectCount === 2, "effect detenido tras scope.dispose()");

const base = signal(5);
const coldComp = computed(() => base.value * 3);
const items = signal([{ id: "r1", label: coldComp }]);
const ops = [];
const rec = createReconciler({
    ir: {
        irVersion: 10,
        root: {
            type: "list",
            id: "lst",
            list: {
                items: { kind: "signal", signal: "items" },
                keyFn: "kf",
                renderPolicy: "native",
                renderItem: {
                    type: "text",
                    text: { binding: { kind: "signal", signal: "label" } },
                },
            },
        },
    },
    signals: { items },
    keyFns: { kf: (x) => x.id },
    nativeList: true,
    emit: (op) => ops.push(op),
});

const setOp = ops.find((o) => o.op === "set-list-items");
check(!!setOp && setOp.items[0].fields.label === 15, "Computed frío evaluado a 15 en set-list-items");
base.value = 7;
const updOp = ops.find((o) => o.op === "list-update");
check(!!updOp && updOp.fields.label === 21, "Computed actualiza a 21 en list-update");
rec.dispose();

print(`PARITY-END core4-reactivity passed=${passed} failed=${failed}`);
if (failed > 0) throw new Error("core4-reactivity failed");
