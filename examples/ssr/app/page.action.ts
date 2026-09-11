// page.action.ts — server actions (protocolo kit 2.5): exports con nombre
// corren SOLO en servidor; el cliente las invoca con callAction().
import { items } from "./store";

export async function addItem(input: { title?: string }) {
    const title = (input?.title ?? "").trim();
    if (!title) return { items: [...items], error: "vacío" };
    items.push(title);
    return { items: [...items] };
}
