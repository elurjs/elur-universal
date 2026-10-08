// elur_clip.h — ElurClip: contenedor que clipea su hijo a la caja
// Yoga (overflow:hidden real). GtkFixed no puede: asigna a cada hijo
// su medida natural y nunca recorta — el hijo dibuja fuera de la
// alocación (medido en máquina: label 170px dentro de fixed 50px).
// ElurClip reporta la caja Yoga almacenada como medida (el padre fixed
// le asigna exactamente la caja) y el clip lo hace GTK vía
// GtkWidget:overflow=hidden sobre la alocación.
#pragma once

#include <gtk/gtk.h>

G_BEGIN_DECLS

#define ELUR_TYPE_CLIP (elur_clip_get_type())
G_DECLARE_FINAL_TYPE(ElurClip, elur_clip, ELUR, CLIP, GtkWidget)

GtkWidget *elur_clip_new(void);
void elur_clip_set_child(ElurClip *self, GtkWidget *child);
GtkWidget *elur_clip_get_child(ElurClip *self);
// Caja Yoga a medida/clip — ≤0 = aún sin caja (medida natural del hijo).
void elur_clip_set_box(ElurClip *self, double w, double h);

G_END_DECLS
