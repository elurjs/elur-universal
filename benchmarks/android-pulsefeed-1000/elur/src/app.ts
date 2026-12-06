// PulseFeed 1000 — Benchmark idéntico a Flutter 3.47.0 y React Native 0.88.1.
// 1.000 tarjetas ricas, lista nativa virtualizada (RecyclerView + Taffy 0.14,
// sin Skia), Hermes V1 HBC 99, filtros en vivo, inversión de 1.000 ítems y
// toggles de favoritos reactivos.
import { computed, repeat, signal, ui } from "@elurjs/universal";

type FeedItem = {
    id: number;
    code: string;
    title: string;
    subtitle: string;
    priority: "Alta" | "Media" | "Normal";
    badgeColor: string;
    avatarColor: string;
    price: string;
    fav: boolean;
    favGlyph: string;
    favBg: string;
    favColor: string;
};

const AVATAR_COLORS = [
    "#1D4ED8",
    "#0F766E",
    "#7C3AED",
    "#B45309",
    "#BE123C",
    "#0369A1",
];

const CITIES = ["Bogotá", "Medellín", "Cali", "Barranquilla", "Cartagena", "Bucaramanga"];
const PRODUCTS = [
    "Sensor Industrial",
    "Módulo Telemetría",
    "Controlador PLC",
    "Gateway IoT",
    "Actuador Lineal",
    "Medidor Energía",
];

function buildInitialItems(count: number): FeedItem[] {
    const out: FeedItem[] = [];
    for (let i = 0; i < count; i++) {
        const num = i + 1;
        const pad = String(num).padStart(4, "0");
        const prIdx = i % 3;
        const priority = prIdx === 0 ? "Alta" : (prIdx === 1 ? "Media" : "Normal");
        const badgeColor = prIdx === 0 ? "#DC2626" : (prIdx === 1 ? "#D97706" : "#16A34A");
        const price = (((i * 37 + 1250) % 98000) / 100).toFixed(2);
        out.push({
            id: num,
            code: `#${pad}`,
            title: `Pedido #${pad} — ${PRODUCTS[i % PRODUCTS.length]}`,
            subtitle: `${CITIES[i % CITIES.length]} · Lote A-${num} · hace ${(i % 59) + 1}m`,
            priority,
            badgeColor,
            avatarColor: AVATAR_COLORS[i % AVATAR_COLORS.length],
            price: `$ ${price}`,
            fav: false,
            favGlyph: "☆",
            favBg: "#F1F5F9",
            favColor: "#64748B",
        });
    }
    return out;
}

export function createApp() {
    const allItems = signal<FeedItem[]>(buildInitialItems(1000));
    const filter = signal<"ALL" | "HIGH">("ALL");
    const reversed = signal(false);

    const favCount = computed(() => {
        const list = allItems.value;
        let n = 0;
        for (let i = 0; i < list.length; i++) if (list[i].fav) n++;
        return n;
    });

    const visible = computed(() => {
        const list = allItems.value;
        const f = filter.value;
        const filtered = f === "HIGH" ? list.filter((it) => it.priority === "Alta") : list;
        return reversed.value ? filtered.slice().reverse() : filtered;
    });

    const subText = computed(
        () => `Items: ${visible.value.length} · Favoritos: ${favCount.value} · Filtro: ${filter.value}`,
    );

    const bgAll = computed(() => (filter.value === "ALL" ? "#2563EB" : "#1E293B"));
    const bgHigh = computed(() => (filter.value === "HIGH" ? "#2563EB" : "#1E293B"));

    const setAll = () => { filter.value = "ALL"; };
    const setHigh = () => { filter.value = "HIGH"; };
    const invert = () => { reversed.value = !reversed.value; };

    const toggleFav = (e?: unknown) => {
        const key = (e as { data?: { key?: string } } | undefined)?.data?.key;
        if (!key) return;
        const id = Number(key);
        const next = allItems.value.slice();
        for (let i = 0; i < next.length; i++) {
            if (next[i].id === id) {
                const fav = !next[i].fav;
                next[i] = {
                    ...next[i],
                    fav,
                    favGlyph: fav ? "★" : "☆",
                    favBg: fav ? "#FEF3C7" : "#F1F5F9",
                    favColor: fav ? "#D97706" : "#64748B",
                };
                break;
            }
        }
        allItems.value = next;
    };

    const feedList = repeat<FeedItem>({
        id: "pulse-list",
        items: visible,
        key: (it) => String(it.id),
        materialization: "host",
        policy: "native",
        virtual: { rowHeight: 92, overscan: 6 },
        template: (row) => ui`
            <column style=${{ height: 92, paddingLeft: 12, paddingRight: 12, paddingTop: 4, paddingBottom: 4 }}>
                <row style=${{
                    height: 84,
                    padding: 12,
                    borderRadius: 12,
                    backgroundColor: "#FFFFFF",
                    alignItems: "center",
                    gap: 10,
                }}>
                    <column style=${{
                        width: 48,
                        height: 48,
                        borderRadius: 24,
                        backgroundColor: row.avatarColor,
                        alignItems: "center",
                        justifyContent: "center",
                    }}>
                        <text style=${{ color: "#FFFFFF", fontSize: 11, fontWeight: "bold" }}>${row.code}</text>
                    </column>
                    <column style=${{ flexGrow: 1, flexShrink: 1, gap: 2 }}>
                        <text props=${{ maxLines: 1 }} style=${{ color: "#0F172A", fontSize: 15, fontWeight: "bold" }}>${row.title}</text>
                        <text props=${{ maxLines: 1 }} style=${{ color: "#475569", fontSize: 12 }}>${row.subtitle}</text>
                        <row>
                            <column style=${{
                                backgroundColor: row.badgeColor,
                                borderRadius: 4,
                                paddingLeft: 6,
                                paddingRight: 6,
                                paddingTop: 2,
                                paddingBottom: 2,
                            }}>
                                <text style=${{ color: "#FFFFFF", fontSize: 10, fontWeight: "bold" }}>${row.priority}</text>
                            </column>
                        </row>
                    </column>
                    <column style=${{ alignItems: "flex-end", justifyContent: "center", gap: 4 }}>
                        <text style=${{ color: "#0F172A", fontSize: 14, fontWeight: "bold" }}>${row.price}</text>
                        <button
                            label="Favorito"
                            @press=${toggleFav}
                            style=${{
                                width: 44,
                                height: 32,
                                borderRadius: 8,
                                backgroundColor: row.favBg,
                                alignItems: "center",
                                justifyContent: "center",
                            }}>
                            <text style=${{ color: row.favColor, fontSize: 16 }}>${row.favGlyph}</text>
                        </button>
                    </column>
                </row>
            </column>
        `,
    });

    return ui`
        <column id="root" style=${{
            backgroundColor: "#F1F5F9",
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
        }}>
            <column style=${{ backgroundColor: "#0F172A", padding: 12, gap: 6 }}>
                <text style=${{ color: "#FFFFFF", fontSize: 20, fontWeight: "bold" }}>PulseFeed 1000 — Elur</text>
                <text style=${{ color: "#94A3B8", fontSize: 13 }}>${subText}</text>
                <row style=${{ gap: 8 }}>
                    <button label="Todos" @press=${setAll} style=${{
                        height: 44, paddingLeft: 14, paddingRight: 14, borderRadius: 8,
                        backgroundColor: bgAll, alignItems: "center", justifyContent: "center",
                    }}>
                        <text style=${{ color: "#FFFFFF", fontSize: 13, fontWeight: "bold" }}>Todos</text>
                    </button>
                    <button label="Alta" @press=${setHigh} style=${{
                        height: 44, paddingLeft: 14, paddingRight: 14, borderRadius: 8,
                        backgroundColor: bgHigh, alignItems: "center", justifyContent: "center",
                    }}>
                        <text style=${{ color: "#FFFFFF", fontSize: 13, fontWeight: "bold" }}>Alta</text>
                    </button>
                    <button label="Invertir" @press=${invert} style=${{
                        height: 44, paddingLeft: 14, paddingRight: 14, borderRadius: 8,
                        backgroundColor: "#1E293B", alignItems: "center", justifyContent: "center",
                    }}>
                        <text style=${{ color: "#FFFFFF", fontSize: 13, fontWeight: "bold" }}>Invertir</text>
                    </button>
                </row>
            </column>
            <scroll-view style=${{ flexGrow: 1, flexShrink: 1 }}>
                ${feedList}
            </scroll-view>
        </column>
    `;
}
