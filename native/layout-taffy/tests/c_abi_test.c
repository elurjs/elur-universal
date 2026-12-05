// Prueba exhaustiva de la C-ABI `native/layout/elur_layout.h` enlazada
// directamente contra `libelur_layout_taffy.a` desde C puro (ADR-0239).
#include "../../layout/elur_layout.h"

#include <assert.h>
#include <math.h>
#include <stdio.h>
#include <string.h>

static void set_str(ElurLayoutTree *t, ElurLayoutNode n, const char *k,
                    const char *v) {
  bool ok = elur_layout_set_style(t, n, k, strlen(k), 0.0, v, strlen(v), false);
  assert(ok);
}

static void set_num(ElurLayoutTree *t, ElurLayoutNode n, const char *k,
                    double v) {
  bool ok = elur_layout_set_style(t, n, k, strlen(k), v, "", 0, true);
  assert(ok);
}

static void assert_near(float actual, float expected, float eps,
                        const char *label) {
  if (fabsf(actual - expected) > eps) {
    fprintf(stderr, "FAIL %s: actual=%.3f expected=%.3f\n", label, actual,
            expected);
    assert(0);
  }
}

typedef struct {
  float intrinsic_w;
  float intrinsic_h;
  int calls;
} MeasureCtx;

static void test_measure(void *ctx, float w, uint8_t w_mode, float h,
                         uint8_t h_mode, float *out_w, float *out_h) {
  MeasureCtx *m = (MeasureCtx *)ctx;
  m->calls++;
  float rw = m->intrinsic_w;
  float rh = m->intrinsic_h;
  if (w_mode == ELUR_MEASURE_EXACTLY) {
    rw = w;
  } else if (w_mode == ELUR_MEASURE_AT_MOST && rw > w) {
    rw = w;
    rh = m->intrinsic_h * 2.0f; // simulated line wrap
  }
  if (h_mode == ELUR_MEASURE_EXACTLY) {
    rh = h;
  }
  *out_w = rw;
  *out_h = rh;
}

static float test_baseline(void *ctx, float w, float h) {
  (void)ctx;
  (void)w;
  return h * 0.75f;
}

int main(void) {
  // 1. Introspección del motor y capacidades
  assert(strcmp(elur_layout_engine_name(), "taffy") == 0);
  assert(elur_layout_has_capability("flex", 4));
  assert(elur_layout_has_capability("grid", 4));
  assert(elur_layout_has_capability("block", 5));
  assert(elur_layout_has_capability("rtl", 3));
  assert(!elur_layout_has_capability("unknown", 7));

  ElurLayoutTree *t = elur_layout_tree_new(0.0f);
  assert(t != NULL);

  // 2. CSS Grid (100px 1fr, gap 10, padding 20, span 1 / -1)
  ElurLayoutNode grid = elur_layout_node_new(t);
  set_str(t, grid, "display", "grid");
  set_str(t, grid, "gridTemplateColumns", "100px 1fr");
  set_str(t, grid, "gridAutoRows", "60px");
  set_num(t, grid, "gap", 10);
  set_num(t, grid, "padding", 20);

  ElurLayoutNode c1 = elur_layout_node_new(t);
  ElurLayoutNode c2 = elur_layout_node_new(t);
  ElurLayoutNode c3 = elur_layout_node_new(t);
  set_str(t, c3, "gridColumn", "1 / -1");

  elur_layout_insert_child(t, grid, c1, 0);
  elur_layout_insert_child(t, grid, c2, 1);
  elur_layout_insert_child(t, grid, c3, 2);
  assert(elur_layout_child_count(t, grid) == 3);
  assert(elur_layout_child_at(t, grid, 2) == c3);

  elur_layout_compute(t, grid, 400.0f, 300.0f, false);

  float x, y, w, h;
  assert(elur_layout_get_rect(t, c1, &x, &y, &w, &h));
  assert_near(x, 20.0f, 0.01f, "c1.x");
  assert_near(y, 20.0f, 0.01f, "c1.y");
  assert_near(w, 100.0f, 0.01f, "c1.w");
  assert_near(h, 60.0f, 0.01f, "c1.h");

  assert(elur_layout_get_rect(t, c2, &x, &y, &w, &h));
  assert_near(x, 130.0f, 0.01f, "c2.x");
  assert_near(w, 250.0f, 0.01f, "c2.w");

  assert(elur_layout_get_rect(t, c3, &x, &y, &w, &h));
  assert_near(x, 20.0f, 0.01f, "c3.x");
  assert_near(y, 90.0f, 0.01f, "c3.y");
  assert_near(w, 360.0f, 0.01f, "c3.w");

  // 3. move_child + reset_style + clear_padding
  elur_layout_move_child(t, grid, c3, 0);
  assert(elur_layout_child_at(t, grid, 0) == c3);
  assert(elur_layout_reset_style(t, c3, "gridColumn", 10));
  elur_layout_clear_padding(t, grid);
  elur_layout_compute(t, grid, 400.0f, 300.0f, false);
  assert(elur_layout_get_rect(t, c3, &x, &y, &w, &h));
  assert_near(x, 0.0f, 0.01f, "c3_moved.x");
  assert_near(w, 100.0f, 0.01f, "c3_moved.w");

  // 4. Measure callback + baseline + dirty + clear_measure (wrapping in column)
  ElurLayoutNode col = elur_layout_node_new(t);
  set_str(t, col, "flexDirection", "column");
  set_str(t, col, "alignItems", "flex-start");
  ElurLayoutNode leaf = elur_layout_node_new(t);
  MeasureCtx mctx = {180.0f, 22.0f, 0};
  elur_layout_set_measure(t, leaf, test_measure, &mctx);
  elur_layout_set_baseline(t, leaf, test_baseline, &mctx);
  assert(elur_layout_has_measure(t, leaf));
  elur_layout_insert_child(t, col, leaf, 0);
  elur_layout_compute(t, col, 120.0f, 200.0f, false);
  assert(mctx.calls > 0);
  assert(elur_layout_get_rect(t, leaf, &x, &y, &w, &h));
  assert_near(w, 120.0f, 0.01f, "leaf_wrapped.w");
  assert_near(h, 44.0f, 0.01f, "leaf_wrapped.h");

  // Re-measure after intrinsic content changes
  mctx.intrinsic_w = 80.0f;
  mctx.intrinsic_h = 30.0f;
  elur_layout_mark_dirty(t, leaf);
  elur_layout_compute(t, col, 200.0f, 200.0f, false);
  assert(elur_layout_get_rect(t, leaf, &x, &y, &w, &h));
  assert_near(w, 80.0f, 0.01f, "leaf_remeasured.w");
  assert_near(h, 30.0f, 0.01f, "leaf_remeasured.h");

  elur_layout_clear_measure(t, leaf);
  assert(!elur_layout_has_measure(t, leaf));

  // 5. RTL + logical margin + display:contents + display:none
  ElurLayoutNode rtl_row = elur_layout_node_new(t);
  set_str(t, rtl_row, "flexDirection", "row");
  elur_layout_set_dir(t, rtl_row, ELUR_DIR_RTL);

  ElurLayoutNode wrapper = elur_layout_node_new(t);
  set_str(t, wrapper, "display", "contents");
  ElurLayoutNode a = elur_layout_node_new(t);
  set_num(t, a, "width", 50);
  set_num(t, a, "height", 20);
  set_num(t, a, "marginInlineStart", 12);
  ElurLayoutNode hidden = elur_layout_node_new(t);
  set_str(t, hidden, "display", "none");
  assert(elur_layout_is_display_none(t, hidden));

  elur_layout_insert_child(t, wrapper, a, 0);
  elur_layout_insert_child(t, rtl_row, wrapper, 0);
  elur_layout_insert_child(t, rtl_row, hidden, 1);

  elur_layout_compute(t, rtl_row, 200.0f, 100.0f, false);
  // In RTL, marginInlineStart=12 resolves to RIGHT edge: x = 200 - 12 - 50 = 138
  assert_near(elur_layout_get_margin(t, a, ELUR_EDGE_RIGHT), 12.0f, 0.01f,
              "rtl_margin_right");
  assert_near(elur_layout_get_margin(t, a, ELUR_EDGE_LEFT), 0.0f, 0.01f,
              "rtl_margin_left");
  assert(elur_layout_get_rect(t, a, &x, &y, &w, &h));
  assert_near(x, 138.0f, 0.01f, "rtl_contents_a.x");

  // 6. Scroll overflow content size
  ElurLayoutNode sc = elur_layout_node_new(t);
  set_str(t, sc, "overflow", "scroll");
  ElurLayoutNode tall = elur_layout_node_new(t);
  set_num(t, tall, "width", 200);
  set_num(t, tall, "height", 850);
  elur_layout_insert_child(t, sc, tall, 0);
  elur_layout_compute(t, sc, 200.0f, 300.0f, false);
  float cw = 0, ch = 0;
  assert(elur_layout_get_content_size(t, sc, &cw, &ch));
  assert(ch >= 850.0f - 0.1f);

  // 7. Stress: 2,000-cell CSS Grid create → compute → free
  elur_layout_tree_set_scale(t, 2.0f);
  ElurLayoutNode big = elur_layout_node_new(t);
  set_str(t, big, "display", "grid");
  set_str(t, big, "gridTemplateColumns", "repeat(10, 1fr)");
  set_str(t, big, "gridAutoRows", "20px");
  ElurLayoutNode cells[2000];
  for (int i = 0; i < 2000; i++) {
    cells[i] = elur_layout_node_new(t);
    elur_layout_insert_child(t, big, cells[i], (uint32_t)i);
  }
  elur_layout_compute(t, big, 1000.0f, 4000.0f, false);
  assert(elur_layout_get_rect(t, cells[0], &x, &y, &w, &h));
  assert_near(x, 0.0f, 0.01f, "big[0].x");
  assert_near(w, 100.0f, 0.01f, "big[0].w");
  assert(elur_layout_get_rect(t, cells[1999], &x, &y, &w, &h));
  assert_near(x, 900.0f, 0.01f, "big[1999].x");
  assert_near(y, 3980.0f, 0.01f, "big[1999].y");
  for (int i = 0; i < 2000; i++) {
    elur_layout_node_free(t, cells[i]);
  }
  elur_layout_node_free(t, big);

  elur_layout_tree_free(t);
  printf("c_abi_test: ALL ASSERTIONS PASSED (Flex + CSS Grid + Measure + RTL + "
         "contents + scroll + 2000-cell stress)\n");
  return 0;
}
