import { items } from "./store";

export async function load() {
    return { initial: 5, items: [...items] };
}
