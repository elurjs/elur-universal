import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter/scheduler.dart';

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  _installBenchFrameRecorder();
  runApp(const PulseFeedApp());
}

void _installBenchFrameRecorder() {
  final totals = <int>[];
  final builds = <int>[];
  final rasters = <int>[];
  Timer? flushTimer;

  double pct(List<int> sorted, double p) {
    if (sorted.isEmpty) return 0;
    final idx = ((sorted.length - 1) * p).round().clamp(0, sorted.length - 1);
    return sorted[idx] / 1000.0;
  }

  SchedulerBinding.instance.addTimingsCallback((List<FrameTiming> timings) {
    for (final t in timings) {
      totals.add(t.totalSpan.inMicroseconds);
      builds.add(t.buildDuration.inMicroseconds);
      rasters.add(t.rasterDuration.inMicroseconds);
    }
    flushTimer?.cancel();
    flushTimer = Timer(const Duration(milliseconds: 700), () {
      if (totals.isEmpty) return;
      final st = List<int>.from(totals)..sort();
      final sb = List<int>.from(builds)..sort();
      final sr = List<int>.from(rasters)..sort();
      final jank = st.where((us) => us > 16667).length;
      final jankPct = (jank * 100.0 / st.length).toStringAsFixed(2);
      // ignore: avoid_print
      print(
        '[FLUTTER_TIMINGS] count=${st.length} jank=$jank jankPct=$jankPct '
        'p50=${pct(st, 0.50).toStringAsFixed(2)} '
        'p90=${pct(st, 0.90).toStringAsFixed(2)} '
        'p95=${pct(st, 0.95).toStringAsFixed(2)} '
        'p99=${pct(st, 0.99).toStringAsFixed(2)} '
        'buildP50=${pct(sb, 0.50).toStringAsFixed(2)} '
        'rasterP50=${pct(sr, 0.50).toStringAsFixed(2)}',
      );
      totals.clear();
      builds.clear();
      rasters.clear();
    });
  });
}

class FeedItem {
  final int id;
  final String code;
  final String title;
  final String subtitle;
  final String priority;
  final Color badgeColor;
  final Color avatarColor;
  final String price;
  bool fav;

  FeedItem({
    required this.id,
    required this.code,
    required this.title,
    required this.subtitle,
    required this.priority,
    required this.badgeColor,
    required this.avatarColor,
    required this.price,
    this.fav = false,
  });
}

const _avatarColors = [
  Color(0xFF1D4ED8),
  Color(0xFF0F766E),
  Color(0xFF7C3AED),
  Color(0xFFB45309),
  Color(0xFFBE123C),
  Color(0xFF0369A1),
];

const _cities = ['Bogotá', 'Medellín', 'Cali', 'Barranquilla', 'Cartagena', 'Bucaramanga'];
const _products = [
  'Sensor Industrial',
  'Módulo Telemetría',
  'Controlador PLC',
  'Gateway IoT',
  'Actuador Lineal',
  'Medidor Energía',
];

List<FeedItem> buildInitialItems(int count) {
  return List<FeedItem>.generate(count, (i) {
    final num = i + 1;
    final pad = num.toString().padLeft(4, '0');
    final prIdx = i % 3;
    final priority = prIdx == 0 ? 'Alta' : (prIdx == 1 ? 'Media' : 'Normal');
    final badgeColor = prIdx == 0
        ? const Color(0xFFDC2626)
        : (prIdx == 1 ? const Color(0xFFD97706) : const Color(0xFF16A34A));
    final price = ((i * 37 + 1250) % 98000 / 100.0).toStringAsFixed(2);
    return FeedItem(
      id: num,
      code: '#$pad',
      title: 'Pedido #$pad — ${_products[i % _products.length]}',
      subtitle: '${_cities[i % _cities.length]} · Lote A-$num · hace ${(i % 59) + 1}m',
      priority: priority,
      badgeColor: badgeColor,
      avatarColor: _avatarColors[i % _avatarColors.length],
      price: '\$ $price',
    );
  });
}

class PulseFeedApp extends StatelessWidget {
  const PulseFeedApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'PulseFeed 1000',
      debugShowCheckedModeBanner: false,
      theme: ThemeData(useMaterial3: false),
      home: const PulseFeedScreen(),
    );
  }
}

class PulseFeedScreen extends StatefulWidget {
  const PulseFeedScreen({super.key});

  @override
  State<PulseFeedScreen> createState() => _PulseFeedScreenState();
}

class _PulseFeedScreenState extends State<PulseFeedScreen> {
  final List<FeedItem> _all = buildInitialItems(1000);
  late List<FeedItem> _visible = List<FeedItem>.from(_all);
  String _filter = 'ALL';
  int _favCount = 0;

  void _applyFilter(String next) {
    setState(() {
      _filter = next;
      if (next == 'HIGH') {
        _visible = _all.where((e) => e.priority == 'Alta').toList();
      } else {
        _visible = List<FeedItem>.from(_all);
      }
    });
  }

  void _reverseList() {
    setState(() {
      _visible = _visible.reversed.toList();
    });
  }

  void _toggleFav(FeedItem item) {
    setState(() {
      item.fav = !item.fav;
      _favCount += item.fav ? 1 : -1;
    });
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: const Color(0xFFF1F5F9),
      body: SafeArea(
        child: Column(
          children: [
            Container(
              color: const Color(0xFF0F172A),
              padding: const EdgeInsets.all(12),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Text(
                    'PulseFeed 1000 — Flutter',
                    style: TextStyle(
                      color: Colors.white,
                      fontSize: 20,
                      fontWeight: FontWeight.bold,
                    ),
                  ),
                  const SizedBox(height: 4),
                  Text(
                    'Items: ${_visible.length} · Favoritos: $_favCount · Filtro: $_filter',
                    style: const TextStyle(color: Color(0xFF94A3B8), fontSize: 13),
                  ),
                  const SizedBox(height: 8),
                  Row(
                    children: [
                      _HeaderBtn(label: 'Todos', active: _filter == 'ALL', onTap: () => _applyFilter('ALL')),
                      const SizedBox(width: 8),
                      _HeaderBtn(label: 'Alta', active: _filter == 'HIGH', onTap: () => _applyFilter('HIGH')),
                      const SizedBox(width: 8),
                      _HeaderBtn(label: 'Invertir', active: false, onTap: _reverseList),
                    ],
                  ),
                ],
              ),
            ),
            Expanded(
              child: ListView.builder(
                itemCount: _visible.length,
                itemExtent: 92,
                itemBuilder: (context, index) {
                  final item = _visible[index];
                  return Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 4),
                    child: Container(
                      height: 84,
                      padding: const EdgeInsets.all(12),
                      decoration: BoxDecoration(
                        color: Colors.white,
                        borderRadius: BorderRadius.circular(12),
                      ),
                      child: Row(
                        children: [
                          Container(
                            width: 48,
                            height: 48,
                            alignment: Alignment.center,
                            decoration: BoxDecoration(
                              color: item.avatarColor,
                              borderRadius: BorderRadius.circular(24),
                            ),
                            child: Text(
                              item.code,
                              style: const TextStyle(
                                color: Colors.white,
                                fontSize: 11,
                                fontWeight: FontWeight.bold,
                              ),
                            ),
                          ),
                          const SizedBox(width: 12),
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              mainAxisAlignment: MainAxisAlignment.center,
                              children: [
                                Text(
                                  item.title,
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                  style: const TextStyle(
                                    color: Color(0xFF0F172A),
                                    fontSize: 15,
                                    fontWeight: FontWeight.bold,
                                  ),
                                ),
                                const SizedBox(height: 2),
                                Text(
                                  item.subtitle,
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                  style: const TextStyle(
                                    color: Color(0xFF475569),
                                    fontSize: 12,
                                  ),
                                ),
                                const SizedBox(height: 4),
                                Container(
                                  padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                                  decoration: BoxDecoration(
                                    color: item.badgeColor,
                                    borderRadius: BorderRadius.circular(4),
                                  ),
                                  child: Text(
                                    item.priority,
                                    style: const TextStyle(
                                      color: Colors.white,
                                      fontSize: 10,
                                      fontWeight: FontWeight.bold,
                                    ),
                                  ),
                                ),
                              ],
                            ),
                          ),
                          const SizedBox(width: 8),
                          Column(
                            mainAxisAlignment: MainAxisAlignment.center,
                            crossAxisAlignment: CrossAxisAlignment.end,
                            children: [
                              Text(
                                item.price,
                                style: const TextStyle(
                                  color: Color(0xFF0F172A),
                                  fontSize: 14,
                                  fontWeight: FontWeight.bold,
                                ),
                              ),
                              const SizedBox(height: 4),
                              GestureDetector(
                                onTap: () => _toggleFav(item),
                                child: Container(
                                  width: 44,
                                  height: 32,
                                  alignment: Alignment.center,
                                  decoration: BoxDecoration(
                                    color: item.fav ? const Color(0xFFFEF3C7) : const Color(0xFFF1F5F9),
                                    borderRadius: BorderRadius.circular(8),
                                  ),
                                  child: Text(
                                    item.fav ? '★' : '☆',
                                    style: TextStyle(
                                      color: item.fav ? const Color(0xFFD97706) : const Color(0xFF64748B),
                                      fontSize: 16,
                                    ),
                                  ),
                                ),
                              ),
                            ],
                          ),
                        ],
                      ),
                    ),
                  );
                },
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _HeaderBtn extends StatelessWidget {
  final String label;
  final bool active;
  final VoidCallback onTap;

  const _HeaderBtn({required this.label, required this.active, required this.onTap});

  @override
  Widget build(BuildContext context) {
    return GestureDetector(
      onTap: onTap,
      child: Container(
        height: 44,
        padding: const EdgeInsets.symmetric(horizontal: 14),
        alignment: Alignment.center,
        decoration: BoxDecoration(
          color: active ? const Color(0xFF2563EB) : const Color(0xFF1E293B),
          borderRadius: BorderRadius.circular(8),
        ),
        child: Text(
          label,
          style: const TextStyle(color: Colors.white, fontSize: 13, fontWeight: FontWeight.bold),
        ),
      ),
    );
  }
}
