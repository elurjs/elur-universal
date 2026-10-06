// Ajustes: idioma, unidades, carta (sistema/día/noche — la elección se
// persiste vía createTheme, ADR-0132) y el puerto más cercano (permiso
// de ubicación del sistema en Android, Geolocation en web).
import { computed } from "@elurjs/core/signals";
import { ui, type UIResult } from "../../../../src/ir/ui";
import { c, theme, type } from "../../theme";
import { lang, msg, tr, unit } from "../../i18n";
import { findNearest, geo, nearest } from "../../state";
import { portById } from "../../ports";
import { frame, type Ctx } from "../../ui/frame";
import { group, pill, segmented } from "../../ui/controls";

export function generateMetadata() {
    return { title: "Ajustes — Mareas", robots: "noindex" };
}

export default function Page(ctx: Ctx) {
    const status = computed(() => {
        const g = geo.value;
        const n = nearest.value;
        if (g === "busy") return msg("locating");
        if (g === "denied") return msg("denied");
        if (g === "unavailable") return msg("unavailable");
        if (n) return `${msg("nearestIs")} ${portById(n.id)?.name ?? n.id}${lang.value === "es" ? ", a " : ", "}${n.km} km.`;
        return "";
    });
    const nearestPath = computed(() => "/puerto/" + (nearest.value?.id ?? ""));

    return frame(ctx, "settings", ui`
        <column style=${{ gap: 36, maxWidth: 640 }}>
            <text as="h1" style=${type.h1()}>${tr("settings")}</text>
            ${group(tr("language"), segmented([
        { label: "Español", on: computed(() => lang.value === "es"), pick: () => { lang.value = "es"; } },
        { label: "English", on: computed(() => lang.value === "en"), pick: () => { lang.value = "en"; } },
    ]))}
            ${group(tr("units"), segmented([
        { label: tr("metres"), on: computed(() => unit.value === "m"), pick: () => { unit.value = "m"; } },
        { label: tr("feet"), on: computed(() => unit.value === "ft"), pick: () => { unit.value = "ft"; } },
    ]))}
            ${group(tr("chart"), segmented([
        { label: tr("system"), on: computed(() => theme.choice.value === "system"), pick: () => theme.set("system") },
        { label: tr("day"), on: computed(() => theme.choice.value === "day"), pick: () => theme.set("day") },
        { label: tr("night"), on: computed(() => theme.choice.value === "night"), pick: () => theme.set("night") },
    ]))}
            ${group(tr("nearest"), ui`
                <column style=${{ gap: 12, alignItems: "flex-start" }}>
                    ${pill(tr("locate"), { value: false }, () => { void findNearest(); }, true)}
                    <text live="polite" style=${type.body(c.sounding)}>${status}</text>
                    <text as="a" href=${nearestPath} role="link"
                          style=${{ ...type.body(c.water), textDecoration: "underline", display: computed(() => (nearest.value && geo.value !== "busy" ? "flex" : "none")) }}>${computed(() => `${msg("fullTable")} ${portById(nearest.value?.id ?? "")?.name ?? ""}`)}</text>
                </column>`)}
            ${group(tr("about"), ui`<text style=${type.body()}>${tr("madeWith")}</text>`)}
        </column>`);
}
