/**
 * Inyección de dependencias universal (`provide`, `inject`, `createInjectionKey`)
 * sobre `@elurjs/core/context`.
 *
 * 100 % DOM-free: integrado con `ScreenHost` para que pantallas y layouts
 * compartan dependencias tipadas sin acoplamiento al DOM.
 */

export {
    provide,
    inject,
    createInjectionKey,
    _pushComponentContext,
    _popComponentContext,
    _captureContextSnapshot,
    _withContextSnapshot,
    _withComponentContext,
    type InjectionKey,
} from "@elurjs/core/context";
