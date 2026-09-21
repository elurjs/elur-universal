// @vitest-environment jsdom
// PoC 0.8.3 — Web text input integration
// Valida el flujo bidireccional en web: input → handler → signal → effect → update-text

import { describe, it, expect, beforeEach } from "vitest";
import { signal } from "@elurjs/core/signals";
import { renderIR } from "../../src/backends/web";
import { IR_VERSION, type IRDocument } from "../../src/ir/schema";

function createInputIR(): IRDocument {
    return {
        irVersion: IR_VERSION,
        root: {
            id: "root",
            type: "column",
            style: { gap: 12, padding: 16 },
            children: [
                {
                    id: "searchInput",
                    type: "text-input",
                    props: { placeholder: "Type something..." },
                    events: {
                        input: { handler: "onInput", class: "continuous" },
                        focus: { handler: "onFocus" },
                        blur: { handler: "onBlur" },
                    },
                    style: { padding: 12 },
                },
                {
                    id: "echoLabel",
                    type: "text",
                    text: {
                        binding: {
                            kind: "template",
                            parts: ["You typed: ", ""],
                            expressions: [{ signal: "searchText" }],
                        },
                        initial: "You typed: ",
                    },
                },
                {
                    id: "charCountLabel",
                    type: "text",
                    text: {
                        binding: {
                            kind: "template",
                            parts: ["Characters: ", ""],
                            expressions: [{ signal: "charCount" }],
                        },
                        initial: "Characters: 0",
                    },
                },
            ],
        },
        handlers: {},
    };
}

function setupDOM() {
    const container = document.createElement("div");
    document.body.appendChild(container);
    return container;
}

describe("PoC 0.8.3 — Web text input", () => {
    beforeEach(() => {
        document.body.innerHTML = "";
    });

    it("Render inicial: input + labels visibles", () => {
        const searchText = signal("");
        const charCount = signal(0);
        const container = setupDOM();

        renderIR({
            container,
            ir: createInputIR(),
            signals: { searchText, charCount },
            handlers: {},
        } as any);

        return new Promise<void>((resolve) => {
            requestAnimationFrame(() => {
                const input = container.querySelector("input");
                expect(input).not.toBeNull();
                expect(input?.getAttribute("placeholder")).toBe("Type something...");

                const spans = container.querySelectorAll("span");
                expect(spans.length).toBeGreaterThanOrEqual(2);
                expect(spans[0].textContent).toBe("You typed: ");
                expect(spans[1].textContent).toBe("Characters: 0");
                resolve();
            });
        });
    });

    it("Bidirectional: type 'hello' → label updates", () => {
        const searchText = signal("");
        const charCount = signal(0);
        const container = setupDOM();

        const handlers: Record<string, (e: unknown) => void> = {
            onInput: (e: unknown) => {
                // ADR-0047: el handler recibe el envelope — data.text.
                const text = (e as { data?: { text?: string } })?.data?.text ?? "";
                searchText.value = text;
                charCount.value = text.length;
            },
            onFocus: () => {},
            onBlur: () => {},
        };

        renderIR({
            container,
            ir: createInputIR(),
            signals: { searchText, charCount },
            handlers,
        } as any);

        return new Promise<void>((resolve) => {
            requestAnimationFrame(() => {
                const input = container.querySelector("input")!;
                // Simular typing "hello"
                input.value = "hello";
                input.dispatchEvent(new Event("input", { bubbles: true }));

                requestAnimationFrame(() => {
                    const spans = container.querySelectorAll("span");
                    expect(spans[0].textContent).toBe("You typed: hello");
                    expect(spans[1].textContent).toBe("Characters: 5");
                    resolve();
                });
            });
        });
    });

    it("Focus/blur events fire correctly", () => {
        const searchText = signal("");
        const charCount = signal(0);
        const focusState = signal("not focused");
        const container = setupDOM();

        const handlers: Record<string, (e: unknown) => void> = {
            onInput: (e: unknown) => {
                // ADR-0047: el handler recibe el envelope — data.text.
                const text = (e as { data?: { text?: string } })?.data?.text ?? "";
                searchText.value = text;
                charCount.value = text.length;
            },
            onFocus: () => { focusState.value = "focused"; },
            onBlur: () => { focusState.value = "not focused"; },
        };

        renderIR({
            container,
            ir: createInputIR(),
            signals: { searchText, charCount, focusState },
            handlers,
        } as any);

        return new Promise<void>((resolve) => {
            requestAnimationFrame(() => {
                const input = container.querySelector("input")!;

                // Focus
                input.dispatchEvent(new Event("focus", { bubbles: true }));
                requestAnimationFrame(() => {
                    expect(focusState.value).toBe("focused");

                    // Blur
                    input.dispatchEvent(new Event("blur", { bubbles: true }));
                    requestAnimationFrame(() => {
                        expect(focusState.value).toBe("not focused");
                        resolve();
                    });
                });
            });
        });
    });

    it("Accented chars: type 'café' → label shows 'café'", () => {
        const searchText = signal("");
        const charCount = signal(0);
        const container = setupDOM();

        const handlers: Record<string, (e: unknown) => void> = {
            onInput: (e: unknown) => {
                // ADR-0047: el handler recibe el envelope — data.text.
                const text = (e as { data?: { text?: string } })?.data?.text ?? "";
                searchText.value = text;
                charCount.value = text.length;
            },
            onFocus: () => {},
            onBlur: () => {},
        };

        renderIR({
            container,
            ir: createInputIR(),
            signals: { searchText, charCount },
            handlers,
        } as any);

        return new Promise<void>((resolve) => {
            requestAnimationFrame(() => {
                const input = container.querySelector("input")!;
                input.value = "café";
                input.dispatchEvent(new Event("input", { bubbles: true }));

                requestAnimationFrame(() => {
                    const spans = container.querySelectorAll("span");
                    expect(spans[0].textContent).toBe("You typed: café");
                    expect(spans[1].textContent).toBe("Characters: 4");
                    resolve();
                });
            });
        });
    });
});
