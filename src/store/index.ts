/**
 * Tiendas reactivas universales (`createStore`, `ReadonlySignal`) y plugins
 * (`persistPlugin`, `guardPlugin`, `bridgePlugin`, `loggerPlugin`) sobre
 * `@elurjs/core/store` y `@elurjs/core/plugins`.
 *
 * 100 % DOM-free: funciona idéntico en Web, Android (QuickJS-ng / Hermes)
 * y Linux.
 */

export {
    createStore,
    ReadonlySignal,
    type Store,
    type StoreSignals,
    type StoreGetters,
    type CreateStoreOptions,
    type ActionsFactory,
    type GettersFactory,
    type ElurPlugin,
    type GuardFn,
} from "@elurjs/core/store";

export {
    persistPlugin,
    guardPlugin,
    bridgePlugin,
    loggerPlugin,
} from "@elurjs/core/plugins";
