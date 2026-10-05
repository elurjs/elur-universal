import { portScreen } from "../../../screens/port";
import { portById } from "../../../ports";
import type { Ctx } from "../../../ui/frame";

export function generateMetadata({ params }: { params: Record<string, string | string[]> }) {
    const p = portById(String(params.id));
    if (!p) return { title: "Puerto no encontrado — Mareas", robots: "noindex" };
    return {
        title: `Mareas en ${p.name}: pleamar y bajamar de hoy`,
        description: `Horas y alturas de pleamar y bajamar en ${p.name} (${p.region}), con el nivel del agua hora a hora y el coeficiente del día.`,
        openGraph: { type: "article", siteName: "Mareas", locale: "es_ES" },
    };
}

export default function Page(props: Ctx) {
    return portScreen(props);
}
