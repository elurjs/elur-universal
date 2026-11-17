/**
 * Formularios reactivos universales DOM-free sobre `@elurjs/core/form`.
 *
 * Reutiliza íntegramente los validadores (`required`, `minLength`, `maxLength`,
 * `email`, `pattern`, `min`, `max`, `createValidator`, `validators`,
 * `extendValidators`), campos (`elurField`, `elurFieldArray`) y formularios
 * (`createForm`) de `@elurjs/core/form`, adaptando únicamente `onInput` y
 * `handleSubmit` para aceptar tanto eventos DOM como envelopes nativos de
 * `@elurjs/universal` (`{ data: { value, checked } }`) y valores directos
 * en QuickJS-ng y Hermes.
 */

import {
    required,
    minLength,
    maxLength,
    pattern,
    email,
    min,
    max,
    createValidator,
    validators,
    extendValidators,
    elurField as coreElurField,
    elurFieldArray as coreElurFieldArray,
    createForm as coreCreateForm,
    type Validator,
    type ValidatorsBase,
    type ValidateOn,
    type FieldState,
    type FieldArrayState,
    type FormFields,
    type FieldErrors,
    type FormValidators,
    type DeepPartial,
    type FormOptions,
    type FormState,
} from "@elurjs/core/form";

export {
    required,
    minLength,
    maxLength,
    pattern,
    email,
    min,
    max,
    createValidator,
    validators,
    extendValidators,
};
export type {
    Validator,
    ValidatorsBase,
    ValidateOn,
    FieldState,
    FieldArrayState,
    FormFields,
    FieldErrors,
    FormValidators,
    DeepPartial,
    FormOptions,
    FormState,
};

/** Validador cruzado entre dos campos de un `createForm` de `@elurjs/core/form`. */
export function matchField<AllValues extends Record<string, unknown>>(
    otherField: keyof AllValues & string,
    message = "Los campos no coinciden",
): Validator<unknown, AllValues> {
    return createValidator((value, allValues) => {
        if (!allValues) return null;
        return value === allValues[otherField] ? null : message;
    });
}

function isProgrammaticEnvelope(ev: unknown): boolean {
    return Boolean(
        ev &&
        typeof ev === "object" &&
        (ev as { origin?: unknown }).origin === "program",
    );
}

/**
 * Normaliza un evento de `@elurjs/universal` (envelope `{ data: { text, progress, checked } }`,
 * objeto `{ text | value | checked }` o valor primitivo directo) a la forma
 * `{ target: { value, checked, type } }` que consume `elurField.onInput` de
 * `@elurjs/core/form`.
 */
function toCoreInputEvent(ev: unknown, currentVal: unknown): Event {
    if (ev && typeof ev === "object" && "target" in ev && (ev as { target?: unknown }).target) {
        return ev as Event;
    }
    let raw: unknown = ev;
    if (ev && typeof ev === "object") {
        const obj = ev as Record<string, unknown>;
        const src = obj.data && typeof obj.data === "object"
            ? (obj.data as Record<string, unknown>)
            : obj;
        if (typeof currentVal === "number" && "progress" in src && src.progress !== undefined) {
            raw = src.progress;
        } else if ("value" in src) {
            raw = src.value;
        } else if ("text" in src) {
            raw = src.text;
        } else if ("checked" in src) {
            raw = src.checked;
        } else if ("progress" in src) {
            raw = src.progress;
        }
    }
    const isBool = typeof currentVal === "boolean" || typeof raw === "boolean";
    return {
        target: {
            type: isBool ? "checkbox" : "text",
            value: raw === undefined || raw === null ? "" : String(raw),
            checked: Boolean(raw),
        },
    } as unknown as Event;
}

export interface UniversalFieldState<T> extends Omit<FieldState<T>, "onInput"> {
    readonly onInput: (e: unknown) => void;
    readonly onChange: (e: unknown) => void;
}

export type UniversalFormFields<T extends Record<string, unknown>> = {
    [K in keyof T]: UniversalFieldState<T[K]>;
} & Record<string, UniversalFieldState<unknown>>;

function wrapFieldState<T>(field: FieldState<T>): UniversalFieldState<T> {
    const origOnInput = field.onInput;
    const universalOnInput = (ev: unknown): void => {
        if (isProgrammaticEnvelope(ev)) return;
        origOnInput(toCoreInputEvent(ev, field.value.peek()));
    };
    const universalOnChange = (ev: unknown): void => {
        if (isProgrammaticEnvelope(ev)) return;
        origOnInput(toCoreInputEvent(ev, field.value.peek()));
        field.onBlur();
    };
    return Object.assign(field, {
        onInput: universalOnInput,
        onChange: universalOnChange,
    });
}

/** Crea un campo reactivo universal sobre `elurField` de `@elurjs/core/form`. */
export function elurField<T, AllValues = unknown>(
    initialValue: T,
    fieldValidators: Validator<T, AllValues>[] = [],
    validateOn: ValidateOn = "blur",
    getAllValues?: () => AllValues,
): UniversalFieldState<T> {
    return wrapFieldState(
        coreElurField(initialValue, fieldValidators, validateOn, getAllValues),
    );
}

/** Crea un array reactivo de grupos de campos sobre `elurFieldArray` de `@elurjs/core/form`. */
export function elurFieldArray<T extends Record<string, unknown>>(
    initialItems: T[],
    fieldValidators: { [K in keyof T]?: Validator<T[K], unknown>[] } = {},
    validateOn: ValidateOn = "blur",
): FieldArrayState<T> {
    return coreElurFieldArray(initialItems, fieldValidators, validateOn);
}

export interface UniversalFormState<T extends Record<string, unknown>>
    extends Omit<FormState<T>, "fields" | "handleSubmit"> {
    fields: UniversalFormFields<T>;
    readonly isValid: FormState<T>["valid"];
    field<K extends keyof T & string>(name: K): UniversalFieldState<T[K]>;
    validate(): boolean;
    handleSubmit(
        onValid: (values: T) => void | Promise<void>,
    ): (e?: unknown) => Promise<boolean>;
}

/**
 * Crea un formulario reactivo universal respaldado por `createForm` de
 * `@elurjs/core/form`, aceptando tanto eventos DOM como envelopes nativos
 * de `@elurjs/universal` (`@input`, `@change`, `@press` sin `preventDefault`).
 */
export function createForm<T extends Record<string, unknown>>(
    initialValues: T,
    options: FormOptions<T> = {},
): UniversalFormState<T> {
    const coreForm = coreCreateForm(initialValues, options);
    const wrappedMap: Record<string, UniversalFieldState<unknown>> = {};
    for (const k of Object.keys(coreForm.fields)) {
        wrappedMap[k] = wrapFieldState(coreForm.fields[k]);
    }
    const wrappedFields = wrappedMap as UniversalFormFields<T>;

    const validate = (): boolean => {
        for (const k of Object.keys(wrappedMap)) {
            wrappedMap[k]._forceVisible();
        }
        if (options.validate) {
            const customErrors = options.validate(coreForm.values.value);
            if (customErrors) {
                const normalized: Record<string, string | null> = {};
                let hasErr = false;
                for (const k of Object.keys(customErrors)) {
                    const raw = customErrors[k];
                    const msg = Array.isArray(raw) ? (raw[0] ?? null) : (raw ?? null);
                    if (msg) {
                        normalized[k] = msg;
                        hasErr = true;
                    }
                }
                if (hasErr) {
                    coreForm.setErrors(normalized as FieldErrors<T>);
                    return false;
                }
            }
        }
        return coreForm.canSubmit.value;
    };

    const origHandleSubmit = coreForm.handleSubmit;
    const handleSubmit = (onValid: (values: T) => void | Promise<void>) => {
        return async (ev?: unknown): Promise<boolean> => {
            let ran = false;
            let pendingPromise: Promise<void> | undefined;
            const fakeEvent = (
                ev && typeof ev === "object" && typeof (ev as { preventDefault?: unknown }).preventDefault === "function"
                    ? ev
                    : { preventDefault() { } }
            ) as Event;
            const handler = origHandleSubmit((vals) => {
                ran = true;
                const r = onValid(vals);
                if (r instanceof Promise) pendingPromise = r;
                return r;
            });
            handler(fakeEvent);
            if (pendingPromise) await pendingPromise;
            return ran;
        };
    };

    return Object.assign(coreForm, {
        fields: wrappedFields,
        isValid: coreForm.valid,
        field<K extends keyof T & string>(name: K): UniversalFieldState<T[K]> {
            const f = wrappedMap[name];
            if (!f) throw new Error(`[elur/forms] campo desconocido: '${name}'`);
            return f as UniversalFieldState<T[K]>;
        },
        validate,
        handleSubmit,
    });
}

/** Obtiene el `UniversalFieldState` de un campo del formulario por nombre. */
export function useField<
    T extends Record<string, unknown>,
    K extends keyof T & string,
>(form: UniversalFormState<T>, name: K): UniversalFieldState<T[K]> {
    return form.field(name);
}
