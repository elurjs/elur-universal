// examples/select — probe del evento `select` (ADR-0021): el
// text-input reporta {start,end} en unidades UTF-16 a cada cambio de
// cursor/selección; el último payload queda en el <text> de abajo.
import { signal } from "@elurjs/core/signals";
import { mountApp } from "../../src/app/mount";
import { ui } from "../../src/ir/ui";

const log = signal("");

mountApp(ui`
    <column style=${{ flexDirection: "column", padding: 24, gap: 16 }}>
        <text-input id="inp" placeholder="escribe"
                    @select=${(e: unknown) => {
                        const d = (e as { data?: { start?: unknown; end?: unknown } })
                            ?.data ?? {};
                        log.value = `sel:${d.start ?? "?"},${d.end ?? "?"}`;
                    }} />
        <text style=${{ color: "#8fd" }}>${() => log.value}</text>
    </column>
`);
