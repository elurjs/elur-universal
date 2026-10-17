// elur_shot.h — captura PNG de la ventana tras el boot (--shot).
// Renderer-agnóstico: snapshot del widget raíz (GtkFixed con sus
// widgets en views; GtkDrawingArea ejecutando su draw_func en skia) →
// GdkTexture vía GskRenderer → gdk_texture_save_to_png. Sirve de
// evidencia pixel-parity del carril Skia contra el path de views.
#pragma once

#include <gtk/gtk.h>
#include <string>

namespace elur {

// Agenda la captura a `path` tras `delayMs` del arranque y cierra la
// app (ventana → quit del main loop).
void scheduleShot(GtkWidget *window, const std::string &path, int delayMs);

} // namespace elur
