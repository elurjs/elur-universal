// Puerto: tabla de un día — marigrama, datos del día y la lista de
// pleamares y bajamares (lista keyed con repeat + filas ui``). En
// escritorio la tabla se coloca al lado del marigrama; en móvil, debajo.
import { signal, computed, type Signal } from "@elurjs/core/signals";
import { ui, repeat, type UIResult } from "../../../../../src/ir/ui";
import { c, type } from "../../../theme";
import { clock, dayLabel, height, msg, tr } from "../../../i18n";
import { isFavorite, now, toggleFavorite } from "../../../state";
import {
    coefficient, dayRange, extremes, heightAt, localDayStart, portById, DAY_MS, PORTS,
    type Extreme, type Port,
} from "../../../ports";
import { divider, frame, goHome, type Ctx } from "../../../ui/frame";
import { marigram } from "../../../ui/marigram";
import { pill } from "../../../ui/controls";

export function generateMetadata({ params }: { params: Record<string, string | string[]> }) {
    const p = portById(String(params.id));
    if (!p) return { title: "Puerto no encontrado — Mareas", robots: "noindex" };
    return {
        title: `Mareas en ${p.name}: pleamar y bajamar de hoy`,
        description: `Horas y alturas de pleamar y bajamar en ${p.name} (${p.region}), con el nivel del agua hora a hora y el coeficiente del día.`,
        openGraph: { type: "article", siteName: "Mareas", locale: "es_ES" },
    };
}

/** Rutas estáticas: una página por puerto (ADR-0137). */
export function generateStaticParams() {
    return PORTS.map((p) => ({ id: p.id }));
}

function fact(label: { readonly value: string }, value: { readonly value: string }): UIResult {
    return ui`
        <column style=${{ gap: 2, minWidth: 128 }}>
            <text style=${type.small()}>${label}</text>
            <text style=${type.data(24)}>${value}</text>
        </column>`;
}

function extremeRow(p: Port, e: Extreme): UIResult {
    return ui`
        <column>
            ${divider()}
            <row style=${{ alignItems: "center", gap: 12, paddingBlock: 12 }}>
                <text style=${{ ...type.body(), flexGrow: 1 }}>${tr(e.kind)}</text>
                <text style=${type.data(21)}>${clock(p, e.t)}</text>
                <text style=${{ ...type.data(16, c.sounding), minWidth: 84, textAlign: "right" }}>${computed(() => height(e.h))}</text>
            </row>
        </column>`;
}

function notFound(ctx: Ctx): UIResult {
    return frame(ctx, "port", ui`
        <column style=${{ gap: 16 }}>
            <text as="h1" style=${type.h2()}>${tr("notFound")}</text>
            <text as="a" href="/" role="link" @press=${goHome(ctx)}
                  style=${{ ...type.body(c.water), textDecoration: "underline" }}>${tr("allPorts")}</text>
        </column>`);
}

export default function Page(ctx: Ctx) {
    const p = portById(String(ctx.params.id ?? ""));
    if (!p) return notFound(ctx);
    const offset = signal(0);
    const dayStart = computed(() => localDayStart(p, now.value + offset.value * DAY_MS));
    const list = computed(() => extremes(p, dayStart.value)) as unknown as Signal<Extreme[]>;
    const fav = isFavorite(p.id);
    const shift = (d: number) => () => { offset.value = Math.max(-3, Math.min(6, offset.value + d)); };

    return frame(ctx, "port", ui`
        <column style=${{ gap: 28 }}>
            <text as="a" href="/" role="link" @press=${goHome(ctx)}
                  style=${{ ...type.body(c.water), textDecoration: "none", alignSelf: "flex-start", paddingBlock: 6 }}>${tr("back")}</text>
            <row style=${{ flexWrap: "wrap", alignItems: "flex-end", justifyContent: "space-between", gap: 16 }}>
                <column style=${{ gap: 4 }}>
                    <text as="h1" style=${type.h1()}>${p.name}</text>
                    <text style=${type.note()}>${p.region}</text>
                </column>
                ${pill(computed(() => msg(fav.value ? "saved" : "save")), fav, () => toggleFavorite(p.id), true)}
            </row>
            <column as="nav" label=${computed(() => dayLabel(p, dayStart.value))} style=${{ gap: 12 }}>
                <text live="polite" style=${type.h3()}>${computed(() => dayLabel(p, dayStart.value))}</text>
                <row style=${{ gap: 8, flexWrap: "wrap" }}>
                    ${pill(tr("prev"), { value: false }, shift(-1))}
                    ${pill(tr("today"), computed(() => offset.value === 0), () => { offset.value = 0; })}
                    ${pill(tr("next"), { value: false }, shift(1))}
                </row>
            </column>
            <row style=${{ flexWrap: "wrap", gap: 36 }}>
                <column style=${{ flexGrow: 2, flexShrink: 1, flexBasis: 420, gap: 24 }}>
                    ${marigram({ value: p }, dayStart, 168)}
                    <row style=${{ flexWrap: "wrap", gap: 24 }}>
                        ${fact(tr("coef"), computed(() => String(coefficient(p, dayStart.value))))}
                        ${fact(tr("range"), computed(() => height(dayRange(p, dayStart.value))))}
                        ${fact(tr("levelNow"), computed(() => height(heightAt(p, now.value))))}
                    </row>
                </column>
                <column as="section" style=${{ flexGrow: 1, flexShrink: 1, flexBasis: 280, gap: 4 }}>
                    <text as="h2" style=${{ ...type.h3(), paddingBottom: 8 }}>${tr("table")}</text>
                    <column>
                        ${repeat({ items: list, key: (e) => `${e.kind}${Math.round(e.t / 60_000)}`, render: (e) => extremeRow(p, e) })}
                    </column>
                </column>
            </row>
        </column>`);
}
