// PoC §5.7 — Taffy 0.14 como motor de CSS Grid nativo (evaluación EXTERNA
// al framework — nada de esto viaja por el wire ni toca el renderer).
//
// Lo que se evalúa:
//   A) Paridad con GridDelegate (ADR-0122): grid uniforme N cols + gap +
//      fila al máximo — mismo output que el delegado Kotlin.
//   B) Lo que el delegado NO expresa: fr units, spans, auto-placement,
//      tracks de tamaño mixto (px + fr + auto), grid_area nombrada.
//   C) Coste: microbench de compute_layout sobre árbol de 1000 celdas.
//
// Conclusión esperada (a verificar): el gap de features entre ADR-0122 y
// CSS Grid completo es real pero acotado — fr/spans/auto-placement.
use taffy::prelude::*;

fn leaf(t: &mut TaffyTree<()>, w: f32, h: f32) -> NodeId {
    t.new_leaf(Style {
        size: Size { width: length(w), height: length(h) },
        ..Default::default()
    })
    .unwrap()
}

fn main() {
    // ── A) Paridad con GridDelegate: 3 cols uniformes, gap 10, fila al
    //    máximo de sus hijas. GridDelegate Kotlin da colW=(W-2g)/3 y
    //    tops acumulados por fila — Taffy debe reproducirlo.
    let mut t: TaffyTree<()> = TaffyTree::new();
    let hs = [50.0f32, 80.0, 20.0, 40.0]; // mismas alturas que el test JVM
    let mut kids = Vec::new();
    for h in hs {
        let leaf = t
            .new_leaf(Style {
                size: Size { width: auto(), height: length(h) },
                ..Default::default()
            })
            .unwrap();
        kids.push(leaf);
    }
    let grid = t
        .new_with_children(
            Style {
                display: Display::Grid,
                grid_template_columns: vec![fr(1.0), fr(1.0), fr(1.0)],
                gap: Size { width: length(10.0), height: length(10.0) },
                size: Size { width: length(310.0), height: auto() },
                ..Default::default()
            },
            &kids,
        )
        .unwrap();
    t.compute_layout(grid, Size::MAX_CONTENT).unwrap();

    let col_w = (310.0 - 20.0) / 3.0; // 96.67 — mismo que el test JVM
    println!("== A) grid uniforme 3col (W=310, gap=10) ==");
    for (i, k) in kids.iter().enumerate() {
        let l = t.layout(*k).unwrap();
        let row = (i / 3) as f32;
        let col = (i % 3) as f32;
        let exp_x = col * (col_w + 10.0);
        let exp_y = if i < 3 { 0.0 } else { 80.0 + 10.0 };
        let ok = (l.location.x - exp_x).abs() < 0.5
            && (l.location.y - exp_y).abs() < 0.5
            && (l.size.width - col_w).abs() < 0.5;
        println!(
            "  h{} x={:.1} y={:.1} w={:.1} h={:.1}  expect x={:.1} y={:.1} w={:.1} {}",
            i + 1, l.location.x, l.location.y, l.size.width, l.size.height,
            exp_x, exp_y, col_w, if ok { "OK" } else { "MISMATCH" }
        );
        let _ = row;
    }
    let gl = t.layout(grid).unwrap();
    println!("  box h={:.1} (expect 130 = 80+10+40)", gl.size.height);

    // ── B) Features que GridDelegate no expresa ──
    println!("\n== B) fr + spans + tracks mixtos ==");
    let mut t2: TaffyTree<()> = TaffyTree::new();
    // header a todo lo ancho, sidebar 80px, main fr, footer span 2
    let header = t2
        .new_leaf(Style {
            size: Size { width: auto(), height: length(40.0) },
            grid_column: Line { start: line(1), end: span(3) },
            grid_row: line(1),
            ..Default::default()
        })
        .unwrap();
    let sidebar = t2
        .new_leaf(Style {
            size: Size { width: auto(), height: auto() },
            grid_column: Line { start: line(1), end: span(1) },
            grid_row: line(2),
            ..Default::default()
        })
        .unwrap();
    let main = t2
        .new_leaf(Style {
            size: Size { width: auto(), height: length(100.0) },
            grid_column: Line { start: line(2), end: span(2) },
            grid_row: line(2),
            ..Default::default()
        })
        .unwrap();
    let footer = t2
        .new_leaf(Style {
            size: Size { width: auto(), height: length(30.0) },
            grid_column: Line { start: line(2), end: span(2) },
            grid_row: line(3),
            ..Default::default()
        })
        .unwrap();
    let grid2 = t2
        .new_with_children(
            Style {
                display: Display::Grid,
                grid_template_columns: vec![length(80.0), fr(1.0), fr(1.0)],
                gap: Size { width: length(10.0), height: length(10.0) },
                size: Size { width: length(400.0), height: auto() },
                ..Default::default()
            },
            &[header, sidebar, main, footer],
        )
        .unwrap();
    t2.compute_layout(grid2, Size::MAX_CONTENT).unwrap();
    for (name, n) in [("header", header), ("sidebar", sidebar), ("main", main), ("footer", footer)] {
        let l = t2.layout(n).unwrap();
        println!(
            "  {name}: x={:.1} y={:.1} w={:.1} h={:.1}",
            l.location.x, l.location.y, l.size.width, l.size.height
        );
    }
    // sidebar/main/fotter: sidebar w=80, main x=90 w=(400-80-20)/2*... fr reparte resto
    // main: x=90, w=(400-90-10)/2? tracks: 80px + 2fr → fr = (400-80-2*10)/2 = 150

    // ── C) Microbench — 1000 celdas, 10 iteraciones ──
    println!("\n== C) bench compute_layout (grid 10x100 = 1000 celdas) ==");
    let mut t3: TaffyTree<()> = TaffyTree::new();
    let mut kids3 = Vec::with_capacity(1000);
    for _ in 0..1000 {
        kids3.push(
            t3.new_leaf(Style {
                size: Size { width: length(20.0), height: length(20.0) },
                ..Default::default()
            })
            .unwrap(),
        );
    }
    let grid3 = t3
        .new_with_children(
            Style {
                display: Display::Grid,
                grid_template_columns: vec![fr(1.0); 10],
                gap: Size { width: length(4.0), height: length(4.0) },
                size: Size { width: length(800.0), height: auto() },
                ..Default::default()
            },
            &kids3,
        )
        .unwrap();
    let t0 = std::time::Instant::now();
    const ITERS: u32 = 10;
    for _ in 0..ITERS {
        t3.compute_layout(grid3, Size::MAX_CONTENT).unwrap();
    }
    let dt = t0.elapsed();
    println!(
        "  1000 celdas × {ITERS} iters: {:?} total ({:?}/iter)",
        dt,
        dt / ITERS
    );
}
