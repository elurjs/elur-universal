// elur_clip.cpp — ver elur_clip.h. Un hijo, alocado a la alocación
// completa; la medida es la caja Yoga (o natural del hijo hasta que
// llega la primera caja — convergencia tras el primer layout).

#include "elur_clip.h"

struct _ElurClip {
  GtkWidget parent_instance;
  GtkWidget *child = nullptr;
  double bw = -1, bh = -1;
};

G_DEFINE_TYPE(ElurClip, elur_clip, GTK_TYPE_WIDGET)

static void elur_clip_measure(GtkWidget *w, GtkOrientation o, int forSize,
                              int *min, int *nat, int *minB, int *natB) {
  ElurClip *c = ELUR_CLIP(w);
  double box = (o == GTK_ORIENTATION_HORIZONTAL) ? c->bw : c->bh;
  if (box > 0) {
    *min = *nat = (int)(box + .5);
    return;
  }
  if (c->child)
    gtk_widget_measure(c->child, o, forSize, min, nat, minB, natB);
  else {
    *min = *nat = 0;
    if (minB)
      *minB = 0;
    if (natB)
      *natB = 0;
  }
}

static void elur_clip_size_allocate(GtkWidget *w, int width, int height,
                                    int baseline) {
  ElurClip *c = ELUR_CLIP(w);
  if (c->child)
    gtk_widget_allocate(c->child, width, height, baseline, nullptr);
}

static void elur_clip_dispose(GObject *o) {
  ElurClip *c = ELUR_CLIP(o);
  g_clear_pointer(&c->child, gtk_widget_unparent);
  G_OBJECT_CLASS(elur_clip_parent_class)->dispose(o);
}

static void elur_clip_class_init(ElurClipClass *k) {
  GTK_WIDGET_CLASS(k)->measure = elur_clip_measure;
  GTK_WIDGET_CLASS(k)->size_allocate = elur_clip_size_allocate;
  G_OBJECT_CLASS(k)->dispose = elur_clip_dispose;
}

static void elur_clip_init(ElurClip *) {}

GtkWidget *elur_clip_new(void) {
  return (GtkWidget *)g_object_new(ELUR_TYPE_CLIP, NULL);
}

void elur_clip_set_child(ElurClip *self, GtkWidget *child) {
  if (self->child)
    gtk_widget_unparent(self->child);
  self->child = child;
  if (child)
    gtk_widget_set_parent(child, GTK_WIDGET(self));
  gtk_widget_queue_resize(GTK_WIDGET(self));
}

GtkWidget *elur_clip_get_child(ElurClip *self) { return self->child; }

void elur_clip_set_box(ElurClip *self, double w, double h) {
  if (self->bw == w && self->bh == h)
    return;
  self->bw = w;
  self->bh = h;
  gtk_widget_queue_resize(GTK_WIDGET(self));
}
