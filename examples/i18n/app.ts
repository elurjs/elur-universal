// examples/i18n/app.ts — consumidor end-to-end del contrato de
// módulos (ADR-0076/0077/0082, R7.8). La app declara el módulo i18n
// en services.modules.optional de su entry; tras mount.ready el
// entry crea el servicio con la entrada negociada y lo publica en
// i18nSlot — la UI re-renderiza por señal, sin mounts tardíos ni
// ramas por plataforma en la app.

import { signal, computed } from "@elurjs/core/signals";
import { ui, type UIResult } from "../../src/ir/ui";
import type { I18n } from "../../packages/i18n/src/index";

/** Servicio resuelto + procedencia de la negociación ("host" =
 *  ModuleHandle vivo del binding nativo/variante web; "fallback" =
 *  sentinel unavailable → I18N_FALLBACK). null = aún no resuelto —
 *  el primer frame no espera al handshake. */
export const i18nSlot = signal<{ svc: I18n; source: string } | null>(null);

/** Mensajes de la app — la tabla es del consumidor; el paquete solo
 *  interpreta el patrón (plural CLDR, params). */
export const MESSAGES = {
    "en-US": {
        items: "{n, plural, one{# item} other{# items}}",
        hello: "Hello from the i18n module",
    },
    "es-ES": {
        items: "{n, plural, one{# ítem} other{# ítems}}",
        hello: "Hola desde el módulo i18n",
    },
};

export function createI18nApp(): UIResult {
    const count = signal(3);

    const resolved = computed(() => i18nSlot.value);
    const line = (pick: (i: I18n) => string, pending: string) =>
        computed(() => {
            const r = resolved.value;
            return r ? pick(r.svc) : pending;
        });

    const status = line(
        () => `module: ${resolved.value!.source}`,
        "module: negotiating…",
    );
    const locale = line((i) => `locale: ${i.locale()}  dir: ${i.dir()}`, "locale: …");
    const hello = line((i) => i.t("hello"), "…");
    const items = line((i) => i.t("items", { n: count.value }), "…");
    const num = line((i) => i.number(1234567.891), "…");
    const date = line(
        (i) => i.date(1727740800000, { dateStyle: "long" }),
        "…",
    );

    const inc = () => { count.value = (count.value as number) + 1; };
    const dec = () => {
        count.value = Math.max(0, (count.value as number) - 1);
    };
    // setLocale muta el servicio (no es una señal): republicar el slot
    // con el mismo svc fuerza el re-cómputo de los derived.
    const setLoc = (tag: string) => () => {
        const r = resolved.value;
        if (!r) return;
        r.svc.setLocale(tag);
        i18nSlot.value = { svc: r.svc, source: r.source };
    };
    const setEs = setLoc("es-ES");
    const setEn = setLoc("en-US");

    return ui`
        <column id="root" style=${{ gap: 10, padding: 16 }}>
            <text as="h1">@elurjs/i18n — consumidor real</text>
            <text>${status}</text>
            <text>${locale}</text>
            <text>${hello}</text>
            <text>${items}</text>
            <text>número: ${num}</text>
            <text>fecha: ${date}</text>
            <row style=${{ gap: 8 }}>
                <button @press=${dec}><text>−</text></button>
                <button @press=${inc}><text>+</text></button>
                <button @press=${setEs}><text>es-ES</text></button>
                <button @press=${setEn}><text>en-US</text></button>
            </row>
        </column>
    `;
}
