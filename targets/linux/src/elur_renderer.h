// elur_renderer.h — costura de selección de renderer del host Linux.
//
// Dos aplicadores implementan el mismo contrato sobre el mismo stream
// {frame, ops} (ADR-0008): Applicator (Platform Views GTK4 — default y
// camino principal) y SkiaApplicator (raster Skia opt-in, ADR-0123 /
// propuesta skia-renderer-arbol, fase 0). El host elige UNA vez en
// hostInit por HostOptions::renderer; el carril Skia solo existe si la
// build lo compiló (ELUR_HAS_SKIA) — sin la lib hay warn explícito y
// fallback a views, nunca silencio ni crash.
#pragma once

#include <gtk/gtk.h>
#include <quickjs.h>

#include "elur_events.h"

namespace elur {

struct HostOptions;

class HostRenderer {
public:
  virtual ~HostRenderer() = default;
  // `surface` = widget raíz de la ventana: GtkFixed (views) o
  // GtkDrawingArea (skia) — lo crea main.cpp según la elección.
  // `opts` expone bundleDir & cía al aplicador (el carril Skia resuelve
  // assets de imagen contra bundleDir; views lo ignora por ahora).
  virtual void init(GtkWidget *surface, const HostOptions &opts,
                    HostCallbacks cb) = 0;
  virtual void shutdown() = 0;
  virtual void applyFrame(JSContext *ctx, JSValueConst v) = 0;
  virtual void setViewport(int w, int h) = 0;
  virtual void setRtl(bool rtl) = 0;
  virtual void setTrace(bool on) = 0;
  virtual bool measureInWindow(int id, double &x, double &y, double &w,
                               double &h) {
    (void)id;
    x = y = w = h = 0;
    return false;
  }
};

// El renderer activo tras hostInit (antes de init apunta al de views).
extern HostRenderer *g_rend;

} // namespace elur
