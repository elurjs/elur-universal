#include "elur_shot.h"
#include <gtk/gtkwidgetpaintable.h>

namespace elur {
namespace {

struct ShotCtx {
  GtkWidget *window;
  std::string path;
};

gboolean doShot(gpointer data) {
  ShotCtx *ctx = static_cast<ShotCtx *>(data);
  // Snapshot sobre la VENTANA — gtk_widget_paintable_new del child
  // (GtkFixed) no graba hijos vía paintable; el de la window sí.
  GtkWidget *w_ = ctx->window;
  int w = gtk_widget_get_width(w_);
  int h = gtk_widget_get_height(w_);
  if (w <= 0 || h <= 0) {
    g_warning("[shot] child %dx%d — sin caja aún", w, h);
    delete ctx;
    return G_SOURCE_REMOVE;
  }
  // GtkWidgetPaintable dispara el snapshot/draw real del widget
  // (en skia corre el draw_func — captura el raster Skia tal cual).
  GdkPaintable *paintable = gtk_widget_paintable_new(w_);
  GtkSnapshot *snap = gtk_snapshot_new();
  gdk_paintable_snapshot(paintable, snap, w, h);
  g_object_unref(paintable);
  GskRenderNode *node = gtk_snapshot_free_to_node(snap);
  if (node) {
    GdkSurface *surface = gtk_native_get_surface(GTK_NATIVE(w_));
    GskRenderer *renderer = gsk_renderer_new_for_surface(surface);
    graphene_rect_t bounds;
    graphene_rect_init(&bounds, 0, 0, (float)w, (float)h);
    GdkTexture *tex = gsk_renderer_render_texture(renderer, node, &bounds);
    if (tex) {
      gdk_texture_save_to_png(tex, ctx->path.c_str());
      g_message("[shot] %s (%dx%d)", ctx->path.c_str(), w, h);
      g_object_unref(tex);
    } else {
      g_warning("[shot] render_texture devolvió null");
    }
    gsk_renderer_unrealize(renderer);
    g_object_unref(renderer);
    gsk_render_node_unref(node);
  } else {
    g_warning("[shot] snapshot vacío");
  }
  // Cierre limpio: baja la ventana → el main loop sale y corre
  // hostShutdown (mismo camino que el cierre por usuario).
  gtk_window_close(GTK_WINDOW(w_));
  delete ctx;
  return G_SOURCE_REMOVE;
}

} // namespace

void scheduleShot(GtkWidget *window, const std::string &path, int delayMs) {
  ShotCtx *ctx = new ShotCtx{window, path};
  g_timeout_add(delayMs > 0 ? (guint)delayMs : 900, doShot, ctx);
}

} // namespace elur
