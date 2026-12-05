// native/layout/elur_layout.h — C-ABI común y agnóstica del motor de layout
// para todos los hosts nativos (Android, Linux, Windows) y el oráculo
// (ADR-0239). Sin dependencias de Yoga ni de Rust en los consumidores:
// el motor subyacente (Taffy — Flexbox + CSS Grid + Block) es intercambiable
// en compilación sin tocar los aplicadores ni el reconciler.
#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct ElurLayoutTree ElurLayoutTree;
typedef uint32_t ElurLayoutNode;

enum {
  ELUR_MEASURE_UNDEFINED = 0,
  ELUR_MEASURE_EXACTLY = 1,
  ELUR_MEASURE_AT_MOST = 2,
};

enum {
  ELUR_EDGE_LEFT = 0,
  ELUR_EDGE_TOP = 1,
  ELUR_EDGE_RIGHT = 2,
  ELUR_EDGE_BOTTOM = 3,
};

enum {
  ELUR_DIR_INHERIT = 0,
  ELUR_DIR_LTR = 1,
  ELUR_DIR_RTL = 2,
};

typedef void (*ElurMeasureFn)(void *ctx, float w, uint8_t w_mode, float h,
                              uint8_t h_mode, float *out_w, float *out_h);
typedef float (*ElurBaselineFn)(void *ctx, float w, float h);

/** Crea/libera un árbol de layout. `point_scale_factor <= 0` desactiva el
 *  redondeo a píxel (modo oráculo / f32 exacto). */
ElurLayoutTree *elur_layout_tree_new(float point_scale_factor);
void elur_layout_tree_free(ElurLayoutTree *tree);
void elur_layout_tree_set_scale(ElurLayoutTree *tree, float point_scale_factor);

/** Ciclo de vida de nodos (0 = inválido). */
ElurLayoutNode elur_layout_node_new(ElurLayoutTree *tree);
void elur_layout_node_free(ElurLayoutTree *tree, ElurLayoutNode node);

/** Jerarquía lógica (incluyendo hoisting transparente de `display:contents`). */
void elur_layout_insert_child(ElurLayoutTree *tree, ElurLayoutNode parent,
                              ElurLayoutNode child, uint32_t index);
void elur_layout_remove_child(ElurLayoutTree *tree, ElurLayoutNode parent,
                              ElurLayoutNode child);
void elur_layout_move_child(ElurLayoutTree *tree, ElurLayoutNode parent,
                            ElurLayoutNode child, uint32_t index);
uint32_t elur_layout_child_count(const ElurLayoutTree *tree,
                                 ElurLayoutNode parent);
ElurLayoutNode elur_layout_child_at(const ElurLayoutTree *tree,
                                    ElurLayoutNode parent, uint32_t index);

/** Estilos (mismo contrato del wire: key, num, str, is_num). Devuelve true si
 *  la clave afecta al layout (Flexbox, CSS Grid, Block, edges, RTL, etc.). */
bool elur_layout_set_style(ElurLayoutTree *tree, ElurLayoutNode node,
                           const char *key, size_t key_len, double num,
                           const char *str, size_t str_len, bool is_num);
bool elur_layout_reset_style(ElurLayoutTree *tree, ElurLayoutNode node,
                             const char *key, size_t key_len);
void elur_layout_clear_padding(ElurLayoutTree *tree, ElurLayoutNode node);
void elur_layout_set_dir(ElurLayoutTree *tree, ElurLayoutNode node, int8_t dir);
bool elur_layout_is_display_none(const ElurLayoutTree *tree,
                                 ElurLayoutNode node);

/** Margin numérico resuelto (pt) en un edge físico (0 si auto/%). */
float elur_layout_get_margin(const ElurLayoutTree *tree, ElurLayoutNode node,
                             uint8_t edge);

/** Hooks de medición y baseline de hojas nativas (texto/imágenes/inputs). */
void elur_layout_set_measure(ElurLayoutTree *tree, ElurLayoutNode node,
                             ElurMeasureFn fn, void *ctx);
void elur_layout_set_baseline(ElurLayoutTree *tree, ElurLayoutNode node,
                              ElurBaselineFn fn, void *ctx);
void elur_layout_clear_measure(ElurLayoutTree *tree, ElurLayoutNode node);
bool elur_layout_has_measure(const ElurLayoutTree *tree, ElurLayoutNode node);
void elur_layout_mark_dirty(ElurLayoutTree *tree, ElurLayoutNode node);

/** Calcula layout desde `root`. Usa NaN para ejes indefinidos (auto). */
void elur_layout_compute(ElurLayoutTree *tree, ElurLayoutNode root,
                         float avail_w, float avail_h, bool rtl);

/** Lee rect calculado (relativo al padre no-contents) en unidades lógicas. */
bool elur_layout_get_rect(const ElurLayoutTree *tree, ElurLayoutNode node,
                          float *x, float *y, float *w, float *h);
bool elur_layout_get_content_size(const ElurLayoutTree *tree,
                                  ElurLayoutNode node, float *w, float *h);

/** Introspección del motor compilado ("taffy", capacidades: "flex","grid","block"). */
const char *elur_layout_engine_name(void);
bool elur_layout_has_capability(const char *cap, size_t cap_len);

#ifdef __cplusplus
}
#endif
