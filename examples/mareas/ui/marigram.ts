// Marigrama: 24 barras con el nivel del agua de cada hora del día local
// del puerto; la hora en curso va en magenta. Flex puro — sin canvas —
// así se reparte el ancho disponible igual en web y en Android.
import { computed } from "@elurjs/core/signals";
import { ui, type UIResult } from "../../../src/ir/ui";
import { c, type } from "../theme";
import { clock, height, msg } from "../i18n";
import { now } from "../state";
import { extremes, heightAt, level, HOUR_MS, type Port } from "../ports";

type Read<T> = { readonly value: T };

const AXIS = ["00", "06", "12", "18", "24"];

export function marigram(port: Read<Port>, dayStart: Read<number>, h: number): UIResult {
    const bars: UIResult[] = [];
    for (let i = 0; i < 24; i++) {
        const lvl = computed(() => level(port.value, heightAt(port.value, dayStart.value + (i + 0.5) * HOUR_MS)));
        const current = computed(() => {
            const t0 = dayStart.value + i * HOUR_MS;
            return now.value >= t0 && now.value < t0 + HOUR_MS;
        });
        bars.push(ui`
            <column style=${{
                flexGrow: 1, flexShrink: 1, flexBasis: 0, borderRadius: 2,
                height: computed(() => Math.round(6 + lvl.value * (h - 6))),
                backgroundColor: computed(() => (current.value ? c.light.value : c.water.value)),
            }}/>`);
    }
    const summary = computed(() => {
        const p = port.value;
        const parts = extremes(p, dayStart.value).map(
            (e) => `${msg(e.kind)} ${clock(p, e.t)}, ${height(e.h)}`,
        );
        return `${msg("hourly")}. ${parts.join(". ")}.`;
    });
    return ui`
        <column role="img" label=${summary} style=${{ gap: 8 }}>
            <row style=${{ height: h, alignItems: "flex-end", gap: 3 }}>${bars}</row>
            <row style=${{ justifyContent: "space-between" }}>
                ${AXIS.map((a) => ui`<text style=${type.data(12, c.sounding)}>${a}</text>`)}
            </row>
        </column>`;
}

/** Escala de marea vertical: fondo de bajío, agua hasta el nivel actual. */
export function gauge(lvl: Read<number>, h = 64): UIResult {
    return ui`
        <column accessible=${false} style=${{ width: 10, height: h, borderRadius: 5, backgroundColor: c.shoal, justifyContent: "flex-end", overflow: "hidden" }}>
            <column style=${{ height: computed(() => Math.round(lvl.value * h)), backgroundColor: c.water }}/>
        </column>`;
}
