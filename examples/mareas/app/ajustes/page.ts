import { settingsScreen } from "../../screens/settings";
import type { Ctx } from "../../ui/frame";

export function generateMetadata() {
    return { title: "Ajustes — Mareas", robots: "noindex" };
}

export default function Page(props: Ctx) {
    return settingsScreen(props);
}
