// examples/imecomp — probe §2 protocolo composition-safe (ADR-0109)
// on-device. El text-input reporta `composition` + `input`; la app
// registra cada fase en un <text> visible y HACE ECO: al primer input
// con composing=true escribe value="PROG" — el host debe diferir esa
// escritura hasta el fin de composición (verificable en el EditText:
// el tramo provisional no se pisa, y al "end" aparece PROG).
import { signal } from "@elurjs/core/signals";
import { mountApp } from "../../src/app/mount";
import { ui } from "../../src/ir/ui";

const log = signal("");
const val = signal("");
let echoed = false;

const append = (s: string) => { log.value = `${log.value}|${s}`; };
const textOf = (e: unknown) =>
    (e as { data?: { text?: unknown } })?.data?.text?.toString() ?? "";

mountApp(ui`
    <column style=${{ flexDirection: "column", padding: 24, gap: 16 }}>
        <text-input id="inp" placeholder="escribe"
                    value=${val}
                    @input=${(e: unknown) => {
                        const d = (e as { data?: { text?: unknown; composing?: unknown } })
                            ?.data ?? {};
                        append(`I:${d.text ?? ""}:${d.composing === true}`);
                        if (d.composing === true && !echoed) {
                            echoed = true;
                            val.value = "PROG";
                        }
                    }}
                    @composition=${(e: unknown) => {
                        const d = (e as { data?: { phase?: unknown; text?: unknown } })
                            ?.data ?? {};
                        append(`C:${d.phase ?? ""}:${d.text ?? ""}`);
                        if (d.phase === "end") echoed = false;
                    }}/>
        <text id="log">log</text>
        <text>${log}</text>
    </column>
`);
