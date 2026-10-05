import { portsScreen } from "../screens/ports";
import type { Ctx } from "../ui/frame";

export function generateMetadata() {
    return {
        title: "Mareas — pleamar y bajamar en la costa española",
        description: "Próximas pleamares y bajamares de los principales puertos de España, con el nivel del agua hora a hora.",
        openGraph: { type: "website", siteName: "Mareas", locale: "es_ES" },
    };
}

export default function Page(props: Ctx) {
    return portsScreen(props);
}
