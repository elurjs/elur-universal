import React, { useCallback, useMemo, useState } from 'react';
import {
  FlatList,
  Pressable,
  SafeAreaView,
  StatusBar,
  StyleSheet,
  Text,
  View,
} from 'react-native';

interface FeedItem {
  id: number;
  code: string;
  title: string;
  subtitle: string;
  priority: 'Alta' | 'Media' | 'Normal';
  badgeColor: string;
  avatarColor: string;
  price: string;
  fav: boolean;
}

const AVATAR_COLORS = [
  '#1D4ED8',
  '#0F766E',
  '#7C3AED',
  '#B45309',
  '#BE123C',
  '#0369A1',
];

const CITIES = ['Bogotá', 'Medellín', 'Cali', 'Barranquilla', 'Cartagena', 'Bucaramanga'];
const PRODUCTS = [
  'Sensor Industrial',
  'Módulo Telemetría',
  'Controlador PLC',
  'Gateway IoT',
  'Actuador Lineal',
  'Medidor Energía',
];

function buildInitialItems(count: number): FeedItem[] {
  const out: FeedItem[] = new Array(count);
  for (let i = 0; i < count; i++) {
    const num = i + 1;
    const pad = String(num).padStart(4, '0');
    const prIdx = i % 3;
    const priority = prIdx === 0 ? 'Alta' : prIdx === 1 ? 'Media' : 'Normal';
    const badgeColor = prIdx === 0 ? '#DC2626' : prIdx === 1 ? '#D97706' : '#16A34A';
    const price = (((i * 37 + 1250) % 98000) / 100).toFixed(2);
    out[i] = {
      id: num,
      code: `#${pad}`,
      title: `Pedido #${pad} — ${PRODUCTS[i % PRODUCTS.length]}`,
      subtitle: `${CITIES[i % CITIES.length]} · Lote A-${num} · hace ${(i % 59) + 1}m`,
      priority,
      badgeColor,
      avatarColor: AVATAR_COLORS[i % AVATAR_COLORS.length],
      price: `$ ${price}`,
      fav: false,
    };
  }
  return out;
}

const ROW_HEIGHT = 92;

const FeedRow = React.memo(function FeedRow({
  item,
  onToggleFav,
}: {
  item: FeedItem;
  onToggleFav: (id: number) => void;
}) {
  return (
    <View style={styles.rowOuter}>
      <View style={styles.card}>
        <View style={[styles.avatar, { backgroundColor: item.avatarColor }]}>
          <Text style={styles.avatarText}>{item.code}</Text>
        </View>
        <View style={styles.centerCol}>
          <Text numberOfLines={1} style={styles.title}>
            {item.title}
          </Text>
          <Text numberOfLines={1} style={styles.subtitle}>
            {item.subtitle}
          </Text>
          <View style={[styles.badge, { backgroundColor: item.badgeColor }]}>
            <Text style={styles.badgeText}>{item.priority}</Text>
          </View>
        </View>
        <View style={styles.rightCol}>
          <Text style={styles.price}>{item.price}</Text>
          <Pressable
            onPress={() => onToggleFav(item.id)}
            style={[
              styles.favBtn,
              { backgroundColor: item.fav ? '#FEF3C7' : '#F1F5F9' },
            ]}>
            <Text style={[styles.favText, { color: item.fav ? '#D97706' : '#64748B' }]}>
              {item.fav ? '★' : '☆'}
            </Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
});

export default function App() {
  const [allItems, setAllItems] = useState<FeedItem[]>(() => buildInitialItems(1000));
  const [filter, setFilter] = useState<'ALL' | 'HIGH'>('ALL');
  const [reversed, setReversed] = useState(false);

  const favCount = useMemo(
    () => allItems.reduce((acc, it) => acc + (it.fav ? 1 : 0), 0),
    [allItems],
  );

  const visible = useMemo(() => {
    const base = filter === 'HIGH' ? allItems.filter(it => it.priority === 'Alta') : allItems;
    return reversed ? [...base].reverse() : base;
  }, [allItems, filter, reversed]);

  const toggleFav = useCallback((id: number) => {
    setAllItems(prev => prev.map(it => (it.id === id ? { ...it, fav: !it.fav } : it)));
  }, []);

  const renderItem = useCallback(
    ({ item }: { item: FeedItem }) => <FeedRow item={item} onToggleFav={toggleFav} />,
    [toggleFav],
  );

  const keyExtractor = useCallback((item: FeedItem) => String(item.id), []);
  const getItemLayout = useCallback(
    (_: unknown, index: number) => ({
      length: ROW_HEIGHT,
      offset: ROW_HEIGHT * index,
      index,
    }),
    [],
  );

  return (
    <SafeAreaView style={styles.root}>
      <StatusBar barStyle="light-content" backgroundColor="#0F172A" />
      <View style={styles.header}>
        <Text style={styles.headerTitle}>PulseFeed 1000 — React Native</Text>
        <Text style={styles.headerSub}>
          {`Items: ${visible.length} · Favoritos: ${favCount} · Filtro: ${filter}`}
        </Text>
        <View style={styles.btnRow}>
          <Pressable
            onPress={() => setFilter('ALL')}
            style={[styles.hBtn, filter === 'ALL' && styles.hBtnActive]}>
            <Text style={styles.hBtnText}>Todos</Text>
          </Pressable>
          <Pressable
            onPress={() => setFilter('HIGH')}
            style={[styles.hBtn, filter === 'HIGH' && styles.hBtnActive]}>
            <Text style={styles.hBtnText}>Alta</Text>
          </Pressable>
          <Pressable onPress={() => setReversed(r => !r)} style={styles.hBtn}>
            <Text style={styles.hBtnText}>Invertir</Text>
          </Pressable>
        </View>
      </View>
      <FlatList
        data={visible}
        renderItem={renderItem}
        keyExtractor={keyExtractor}
        getItemLayout={getItemLayout}
        initialNumToRender={12}
        maxToRenderPerBatch={12}
        windowSize={7}
        removeClippedSubviews
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#F1F5F9' },
  header: { backgroundColor: '#0F172A', padding: 12 },
  headerTitle: { color: '#FFFFFF', fontSize: 20, fontWeight: 'bold' },
  headerSub: { color: '#94A3B8', fontSize: 13, marginTop: 4 },
  btnRow: { flexDirection: 'row', gap: 8, marginTop: 8 },
  hBtn: {
    height: 44,
    paddingHorizontal: 14,
    borderRadius: 8,
    backgroundColor: '#1E293B',
    justifyContent: 'center',
    alignItems: 'center',
  },
  hBtnActive: { backgroundColor: '#2563EB' },
  hBtnText: { color: '#FFFFFF', fontSize: 13, fontWeight: 'bold' },
  rowOuter: { height: ROW_HEIGHT, paddingHorizontal: 12, paddingVertical: 4 },
  card: {
    height: 84,
    padding: 12,
    borderRadius: 12,
    backgroundColor: '#FFFFFF',
    flexDirection: 'row',
    alignItems: 'center',
  },
  avatar: {
    width: 48,
    height: 48,
    borderRadius: 24,
    justifyContent: 'center',
    alignItems: 'center',
  },
  avatarText: { color: '#FFFFFF', fontSize: 11, fontWeight: 'bold' },
  centerCol: { flex: 1, marginLeft: 12, marginRight: 8, justifyContent: 'center' },
  title: { color: '#0F172A', fontSize: 15, fontWeight: 'bold' },
  subtitle: { color: '#475569', fontSize: 12, marginTop: 2 },
  badge: {
    alignSelf: 'flex-start',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
    marginTop: 4,
  },
  badgeText: { color: '#FFFFFF', fontSize: 10, fontWeight: 'bold' },
  rightCol: { alignItems: 'flex-end', justifyContent: 'center' },
  price: { color: '#0F172A', fontSize: 14, fontWeight: 'bold' },
  favBtn: {
    width: 44,
    height: 32,
    borderRadius: 8,
    marginTop: 4,
    justifyContent: 'center',
    alignItems: 'center',
  },
  favText: { fontSize: 16 },
});
