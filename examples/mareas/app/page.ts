// Inicio: la próxima marea del puerto destacado como tesis (hora grande
// + marigrama) y debajo la costa entera — tarjetas que fluyen en una
// columna en móvil y en varias en escritorio. Es la página file-based
// que sirve el SSR web y —vía routes.gen.ts— la pantalla nativa.
import { computed } from "@elurjs/core/signals";
import { ui, type UIResult } from "../../../src/ir/ui";
import type { EventEnvelope } from "../../../src/events";
import { c, type } from "../theme";
import { clock, height, inTime, msg, tr } from "../i18n";
import { featuredId, isFavorite, now, query } from "../state";
import { PORTS, heightAt, level, localDayStart, nextExtreme, portById, type Port } from "../ports";
import { frame, type Ctx } from "../ui/frame";
import { gauge, marigram } from "../ui/marigram";

export function generateMetadata() {
    return {
        title: "Mareas — pleamar y bajamar en la costa española",
        description: "Próximas pleamares y bajamares de los principales puertos de España, con el nivel del agua hora a hora.",
        openGraph: { type: "website", siteName: "Mareas", locale: "es_ES" },
    };
}

const fold = (s: string) =>
    s.toLowerCase().replace(/[áàä]/g, "a").replace(/[éèë]/g, "e").replace(/[íìï]/g, "i")
        .replace(/[óòö]/g, "o").replace(/[úùü]/g, "u").replace(/ñ/g, "n");

const matches = (p: Port, q: string) => {
    const k = fold(q.trim());
    return k === "" || fold(p.name).indexOf(k) >= 0 || fold(p.region).indexOf(k) >= 0;
};

function portCard(p: Port): UIResult {
    const next = computed(() => nextExtreme(p, now.value));
    const lvl = computed(() => level(p, heightAt(p, now.value)));
    const fav = isFavorite(p.id);
    return ui`
        <row as="a" href=${"/puerto/" + p.id} role="link"
             style=${{
            display: computed(() => (matches(p, query.value) ? "flex" : "none")),
            flexGrow: 1, flexShrink: 1, flexBasis: 300, gap: 16, padding: 16,
            backgroundColor: c.surface, borderWidth: 1, borderStyle: "solid", borderColor: c.rule, borderRadius: 4,
            textDecoration: "none",
        }}>
            ${gauge(lvl)}
            <column style=${{ flexGrow: 1, flexShrink: 1, gap: 2 }}>
                <row style=${{ alignItems: "center", gap: 8 }}>
                    <text style=${type.h3()}>${p.name}</text>
                    <text label=${tr("favorite")} style=${{ ...type.small(c.light), display: computed(() => (fav.value ? "flex" : "none")) }}>●</text>
                </row>
                <text style=${type.small()}>${p.region}</text>
                <row style=${{ alignItems: "flex-end", gap: 10, marginTop: 10 }}>
                    <text style=${type.data(21)}>${computed(() => clock(p, next.value.t))}</text>
                    <text style=${{ ...type.small(), paddingBottom: 2 }}>${computed(() => `${msg(next.value.kind)} ${height(next.value.h)}`)}</text>
                </row>
            </column>
        </row>`;
}

export default function Page(ctx: Ctx) {
    const port = computed(() => portById(featuredId.value) ?? PORTS[0]);
    const next = computed(() => nextExtreme(port.value, now.value));
    const today = computed(() => localDayStart(port.value, now.value));
    const shown = computed(() => PORTS.filter((p) => matches(p, query.value)).length);
    const onSearch = (e: unknown) => { query.value = (e as EventEnvelope<"input">).data.text; };

    return frame(ctx, "ports", ui`
        <column style=${{ gap: 48 }}>
        <column as="section" style=${{ gap: 18 }}>
            <text as="h1" style=${type.h2()}>${computed(() => `${msg(next.value.kind === "high" ? "nextHigh" : "nextLow")} ${port.value.name}`)}</text>
            <row style=${{ alignItems: "flex-end", gap: 16, flexWrap: "wrap" }}>
                <text style=${type.hero()}>${computed(() => clock(port.value, next.value.t))}</text>
                <text style=${{ ...type.note(), paddingBottom: 8 }}>${computed(() => `${height(next.value.h)}, ${inTime(next.value.t - now.value)}`)}</text>
            </row>
            ${marigram(port, today, 128)}
            <text as="a" href=${computed(() => "/puerto/" + port.value.id)} role="link"
                  style=${{ ...type.body(c.water), textDecoration: "underline", alignSelf: "flex-start", paddingBlock: 6 }}>${computed(() => `${msg("fullTable")} ${port.value.name}`)}</text>
        </column>
        <column as="section" style=${{ gap: 16 }}>
            <column style=${{ gap: 6 }}>
                <text as="h2" style=${type.h2()}>${tr("coast")}</text>
                <text style=${type.note()}>${tr("localTime")}</text>
            </column>
            <text-input label=${tr("search")} placeholder=${tr("searchPh")} enterkey="search" @input=${onSearch}
                        style=${{ ...type.body(), backgroundColor: c.surface, borderWidth: 1, borderStyle: "solid", borderColor: c.rule, borderRadius: 6, paddingInline: 14, paddingBlock: 12, width: "100%", maxWidth: 420 }}/>
            <text live="polite" style=${{ ...type.body(c.sounding), display: computed(() => (shown.value === 0 ? "flex" : "none")) }}>${tr("noMatch")}</text>
            <row style=${{ flexWrap: "wrap", gap: 12 }}>
                ${PORTS.map((p) => portCard(p))}
            </row>
        </column>
        </column>`);
}
