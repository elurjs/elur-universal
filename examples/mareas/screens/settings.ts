// Ajustes: idioma, unidades, carta día/noche y el puerto más cercano
// (permiso de ubicación del sistema en Android, Geolocation en web).
import { computed } from "@elurjs/core/signals";
import { ui, type UIResult } from "../../../src/ir/ui";
import { c, mode, type } from "../theme";
import { lang, msg, tr, unit } from "../i18n";
import { findNearest, geo, nearest } from "../state";
import { portById } from "../ports";
import { frame, go, type Ctx } from "../ui/frame";
import { group, pill, segmented } from "../ui/controls";

export function settingsScreen(ctx: Ctx): UIResult {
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
        { label: tr("day"), on: computed(() => mode.value === "day"), pick: () => { mode.value = "day"; } },
        { label: tr("night"), on: computed(() => mode.value === "night"), pick: () => { mode.value = "night"; } },
    ]))}
            ${group(tr("nearest"), ui`
                <column style=${{ gap: 12, alignItems: "flex-start" }}>
                    ${pill(tr("locate"), { value: false }, () => { void findNearest(); }, true)}
                    <text live="polite" style=${type.body(c.sounding)}>${status}</text>
                    <text as="a" href=${nearestPath} role="link" @press=${() => { if (nearest.value) go(ctx, nearestPath.value)(); }}
                          style=${{ ...type.body(c.water), textDecoration: "underline", display: computed(() => (nearest.value && geo.value !== "busy" ? "flex" : "none")) }}>${computed(() => `${msg("fullTable")} ${portById(nearest.value?.id ?? "")?.name ?? ""}`)}</text>
                </column>`)}
            ${group(tr("about"), ui`<text style=${type.body()}>${tr("madeWith")}</text>`)}
        </column>`);
}
