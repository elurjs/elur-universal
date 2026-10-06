// Marco común: cabecera con navegación, contenido desplazable con ancho
// máximo (responsive por flex: el mismo árbol llena un móvil y se centra
// en escritorio) y pie con el aviso de uso.
import { ui, type UIResult } from "../../../src/ir/ui";
import type { Router } from "../../../src/router";
import { c, type } from "../theme";
import { tr, type MsgKey } from "../i18n";

export type Ctx = {
    router: Router;
    params: Record<string, string | string[]>;
    data?: unknown;
};

export type Section = "ports" | "port" | "settings";

/** Vuelve a la lista: reutiliza la entrada raíz del stack si existe. */
export const goHome = (ctx: Ctx) => () => {
    const stack = ctx.router.stack.value;
    if (stack.length > 1 && stack[0].match.path === "/") ctx.router.popTo(stack[0].id);
    else if (stack[stack.length - 1]?.match.path !== "/") void ctx.router.replace("/");
};

export const divider = () => ui`<column style=${{ height: 1, backgroundColor: c.rule }}/>`;

/** Enlace de cabecera — `href` navega solo (ADR-0133); `onPress` solo
 *  cuando la ruta quiere semántica de retorno (pop a la raíz). Un
 *  `@press` explícito sustituye a la navegación de `href`. */
function navLink(key: MsgKey, path: string, active: boolean, onPress?: () => void) {
    const style = {
        ...type.body(active ? c.ink : c.sounding), lineHeight: 1.2,
        fontWeight: active ? "bold" : "normal", paddingBlock: 10,
        paddingInline: 12, textDecoration: "none",
    };
    return onPress
        ? ui`<text as="a" href=${path} role="link" @press=${onPress} style=${style}>${tr(key)}</text>`
        : ui`<text as="a" href=${path} role="link" style=${style}>${tr(key)}</text>`;
}

export function frame(ctx: Ctx, section: Section, content: UIResult): UIResult {
    return ui`
        <column style=${{ flexGrow: 1, flexShrink: 1, minHeight: 0, backgroundColor: c.paper }}>
            <row as="header" style=${{ alignItems: "center", justifyContent: "space-between", paddingInline: 12, paddingBlock: 6, backgroundColor: c.paper }}>
                <text as="a" href="/" role="link" @press=${goHome(ctx)}
                      style=${{ ...type.h3(), fontWeight: "bold", paddingInline: 8, paddingBlock: 8, textDecoration: "none" }}>Mareas</text>
                <row as="nav" label=${tr("sections")} style=${{ alignItems: "center" }}>
                    ${navLink("ports", "/", section !== "settings", goHome(ctx))}
                    ${navLink("settings", "/ajustes", section === "settings")}
                </row>
            </row>
            ${divider()}
            <scroll-view style=${{ flexGrow: 1, flexShrink: 1, minHeight: 0 }}>
                <column style=${{ alignItems: "center" }}>
                    <column as="main" style=${{ width: "100%", maxWidth: 1040, paddingInline: 20, paddingTop: 28, paddingBottom: 40, gap: 44 }}>
                        ${content}
                    </column>
                    <column as="footer" style=${{ width: "100%", maxWidth: 1040, paddingInline: 20, paddingBottom: 32 }}>
                        <text style=${type.small()}>${tr("disclaimer")}</text>
                    </column>
                </column>
            </scroll-view>
        </column>`;
}
