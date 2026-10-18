// elur_skia_a11y.cpp — GObject accesible virtual + manager del árbol
// AT-SPI del carril Skia. Ver el contrato en el header.
#include "elur_skia_a11y.h"

#if ELUR_HAS_SKIA

#include <algorithm>
#include <cstdio>
#include <cstdlib>
#include <unordered_set>

namespace elur {
// ariaRole del carril views (elur_applicator.cpp) — misma tabla ARIA.
bool elurAriaRole(const std::string &, GtkAccessibleRole &);
} // namespace elur

// ElurSkiaA11y — GObject con la interfaz GtkAccessible. El estado que
// GTK no puede derivar de la interfaz (rol para el ATContext, flags de
// plataforma, nivel live) vive en la instancia; la geometría y el
// parentesco se resuelven perezoso sobre el SkiaTree vía el manager —
// así insert/remove/move no requieren re-enlazar nada.
struct _ElurSkiaA11y {
  GObject parent_instance;
  elur::SkiaA11y *mgr; // no poseído — el manager nos sobrevive
  int id;
  GtkATContext *atctx;
  int role; // GtkAccessibleRole — fijo por ATContext (recreado al cambiar)
  bool hidden;
  bool focusable;
  bool focused;
  int liveLevel;
};

enum { SKIA_A11Y_PROP_0, SKIA_A11Y_PROP_ROLE };

G_DECLARE_FINAL_TYPE(ElurSkiaA11y, elur_skia_a11y, ELUR, SKIA_A11Y, GObject)

static void skiaA11yAccessibleInit(GtkAccessibleInterface *iface);
static void skiaA11yTextInit(GtkAccessibleTextInterface *iface);

G_DEFINE_TYPE_WITH_CODE(ElurSkiaA11y, elur_skia_a11y, G_TYPE_OBJECT,
                        G_IMPLEMENT_INTERFACE(GTK_TYPE_ACCESSIBLE,
                                              skiaA11yAccessibleInit)
                            G_IMPLEMENT_INTERFACE(GTK_TYPE_ACCESSIBLE_TEXT,
                                                  skiaA11yTextInit))

static void skiaA11yGetProperty(GObject *obj, guint propId, GValue *value,
                                GParamSpec *) {
  ElurSkiaA11y *self = ELUR_SKIA_A11Y(obj);
  if (propId == SKIA_A11Y_PROP_ROLE)
    g_value_set_enum(value, self->role);
}

static void skiaA11ySetProperty(GObject *obj, guint propId, const GValue *value,
                                GParamSpec *) {
  ElurSkiaA11y *self = ELUR_SKIA_A11Y(obj);
  if (propId == SKIA_A11Y_PROP_ROLE)
    self->role = g_value_get_enum(value);
}

static void skiaA11yDispose(GObject *obj) {
  ElurSkiaA11y *self = ELUR_SKIA_A11Y(obj);
  g_clear_object(&self->atctx);
  G_OBJECT_CLASS(elur_skia_a11y_parent_class)->dispose(obj);
}

static void elur_skia_a11y_class_init(ElurSkiaA11yClass *klass) {
  GObjectClass *oc = G_OBJECT_CLASS(klass);
  oc->get_property = skiaA11yGetProperty;
  oc->set_property = skiaA11ySetProperty;
  oc->dispose = skiaA11yDispose;
  g_object_class_override_property(oc, SKIA_A11Y_PROP_ROLE, "accessible-role");
}

static void elur_skia_a11y_init(ElurSkiaA11y *) {}

static void skiaA11yCtxStateChange(GtkATContext *, gpointer ud) {
  ElurSkiaA11y *a = ELUR_SKIA_A11Y(ud);
  a->mgr->announced(a->id);
}

static GtkATContext *skiaA11yGetAtContext(GtkAccessible *acc) {
  ElurSkiaA11y *self = ELUR_SKIA_A11Y(acc);
  if (self->hidden)
    return nullptr; // accessible:false — fuera del árbol AT
  if (!self->atctx) {
    GdkDisplay *d = gdk_display_get_default();
    if (!d)
      return nullptr;
    self->atctx = gtk_at_context_create((GtkAccessibleRole)self->role, acc, d);
    // state-change solo se emite con el ctx realizado — marca que el
    // acc ya publica eventos por D-Bus (sale de pending_).
    // connect_object: la conexión muere con el acc — el ctx puede
    // sobrevivirle si GTK lo refea externamente (registro/caché).
    if (self->atctx)
      g_signal_connect_object(self->atctx, "state-change",
                              G_CALLBACK(skiaA11yCtxStateChange), self,
                              (GConnectFlags)0);
  }
  return self->atctx ? GTK_AT_CONTEXT(g_object_ref(self->atctx)) : nullptr;
}

static gboolean skiaA11yGetPlatformState(GtkAccessible *acc,
                                         GtkAccessiblePlatformState st) {
  ElurSkiaA11y *self = ELUR_SKIA_A11Y(acc);
  switch (st) {
  case GTK_ACCESSIBLE_PLATFORM_STATE_FOCUSABLE:
    return self->focusable;
  case GTK_ACCESSIBLE_PLATFORM_STATE_FOCUSED:
    return self->focused;
  case GTK_ACCESSIBLE_PLATFORM_STATE_ACTIVE:
    return FALSE;
  }
  return FALSE;
}

static GtkAccessible *skiaA11yGetParent(GtkAccessible *acc) {
  ElurSkiaA11y *self = ELUR_SKIA_A11Y(acc);
  void *p = self->mgr->parentAcc(self->id);
  return p ? GTK_ACCESSIBLE(g_object_ref(p)) : nullptr;
}

static GtkAccessible *skiaA11yGetFirstChild(GtkAccessible *acc) {
  ElurSkiaA11y *self = ELUR_SKIA_A11Y(acc);
  void *c = self->mgr->firstChildAcc(self->id);
  return c ? GTK_ACCESSIBLE(g_object_ref(c)) : nullptr;
}

static GtkAccessible *skiaA11yGetNextSibling(GtkAccessible *acc) {
  ElurSkiaA11y *self = ELUR_SKIA_A11Y(acc);
  void *s = self->mgr->nextSiblingAcc(self->id);
  return s ? GTK_ACCESSIBLE(g_object_ref(s)) : nullptr;
}

static gboolean skiaA11yGetBounds(GtkAccessible *acc, int *x, int *y, int *w,
                                  int *h) {
  ElurSkiaA11y *self = ELUR_SKIA_A11Y(acc);
  int ix, iy, iw, ih;
  if (!self->mgr->bounds(self->id, ix, iy, iw, ih))
    return FALSE;
  *x = ix;
  *y = iy;
  *w = iw;
  *h = ih;
  return TRUE;
}

static void skiaA11yAccessibleInit(GtkAccessibleInterface *iface) {
  iface->get_at_context = skiaA11yGetAtContext;
  iface->get_platform_state = skiaA11yGetPlatformState;
  iface->get_accessible_parent = skiaA11yGetParent;
  iface->get_first_accessible_child = skiaA11yGetFirstChild;
  iface->get_next_accessible_sibling = skiaA11yGetNextSibling;
  iface->get_bounds = skiaA11yGetBounds;
}

// ── GtkAccessibleText — contenido textual del nodo ─────────────────
// atspi exporta org.a11y.atspi.Text solo para objetos que implementan
// GtkAccessibleText (gtkatspitext.c — los vtables alternativos son
// para widgets). EditableText queda restringido a GTK_IS_EDITABLE →
// gap IME declarado: la escritura vía AT llega con GtkIMContext.
static std::string a11yNodeText(ElurSkiaA11y *a) {
  return a->mgr->textContent(a->id);
}

static GBytes *a11yTextGetContents(GtkAccessibleText *self, guint start,
                                   guint end) {
  std::string s = a11yNodeText(ELUR_SKIA_A11Y(self));
  guint len = g_utf8_strlen(s.c_str(), s.size());
  // end<start u offsets fuera de rango → e-b negativo: gsize underflow
  // en g_bytes_new = malloc gigante → heap corruption.
  if (end != G_MAXUINT && end < start)
    end = start;
  if (start > len)
    start = len;
  const gchar *b = g_utf8_offset_to_pointer(s.c_str(), start);
  const gchar *e = end == G_MAXUINT || end > len
                       ? s.c_str() + s.size()
                       : g_utf8_offset_to_pointer(s.c_str(), end);
  return g_bytes_new(b, e - b);
}

static GBytes *a11yTextGetContentsAt(GtkAccessibleText *self, guint offset,
                                     GtkAccessibleTextGranularity gran,
                                     guint *start, guint *end) {
  std::string s = a11yNodeText(ELUR_SKIA_A11Y(self));
  guint len = g_utf8_strlen(s.c_str(), s.size());
  if (gran == GTK_ACCESSIBLE_TEXT_GRANULARITY_CHARACTER && offset < len) {
    *start = offset;
    *end = offset + 1;
    const gchar *b = g_utf8_offset_to_pointer(s.c_str(), offset);
    return g_bytes_new(b, g_utf8_offset_to_pointer(s.c_str(), offset + 1) - b);
  }
  // Word/sentence/line/paragraph → el contenido completo: los nodos
  // son labels cortos single-line en esta fase (sin shaping — el
  // split fino llega con skparagraph en fase 3).
  *start = 0;
  *end = len;
  return g_bytes_new(s.data(), s.size());
}

static guint a11yTextGetCaretPosition(GtkAccessibleText *) { return 0; }

static gboolean a11yTextGetSelection(GtkAccessibleText *, gsize *n,
                                     GtkAccessibleTextRange **ranges) {
  *n = 0;
  *ranges = nullptr;
  return FALSE;
}

static gboolean a11yTextGetAttributes(GtkAccessibleText *self, guint, gsize *n,
                                      GtkAccessibleTextRange **ranges,
                                      char ***names, char ***values) {
  // Contrato defensivo: gtkatspitext.c itera names[i] sin check en
  // GetAttributeValue/GetAttributeRun y los locales del caller llegan
  // sin inicializar — un out-param intocable convierte FALSE en lectura
  // salvaje. Inicializar siempre, devolver strv vacío si no hay attrs.
  *n = 0;
  *ranges = nullptr;
  *names = g_new0(char *, 1);
  *values = g_new0(char *, 1);
  ElurSkiaA11y *a = ELUR_SKIA_A11Y(self);
  const elur::skia::SkiaNode *nd = a->mgr->nodeFor(a->id);
  std::vector<std::string> ns, vs;
  if (nd) {
    // Evidencia tipográfica real del árbol — la misma fuente que la
    // pintura (visual.fontFamily resuelto por el glue, fontSizePx).
    if (auto it = nd->visual.find("fontFamily");
        it != nd->visual.end() && !it->second.empty()) {
      ns.push_back("family-name");
      vs.push_back(it->second);
    }
    if (nd->fontSizePx > 0) {
      char b[24];
      snprintf(b, sizeof b, "%d", (int)(nd->fontSizePx * 0.75 + 0.5f));
      ns.push_back("size");
      vs.push_back(b); // px → pt, como lo reporta Pango
    }
    if (auto it = nd->visual.find("fontWeight");
        it != nd->visual.end() && !it->second.empty()) {
      ns.push_back("weight");
      vs.push_back(it->second == "bold" ? "700" : it->second);
    }
  }
  if (ns.empty())
    return FALSE;
  guint len = g_utf8_strlen(a11yNodeText(a).c_str(), -1);
  *ranges = g_new(GtkAccessibleTextRange, ns.size());
  *names = g_new(char *, ns.size() + 1);
  *values = g_new(char *, ns.size() + 1);
  for (size_t i = 0; i < ns.size(); i++) {
    (*ranges)[i] = {0, len};
    (*names)[i] = g_strdup(ns[i].c_str());
    (*values)[i] = g_strdup(vs[i].c_str());
  }
  (*names)[ns.size()] = nullptr;
  (*values)[ns.size()] = nullptr;
  *n = ns.size();
  return TRUE;
}

static void a11yTextGetDefaultAttributes(GtkAccessibleText *, char ***names,
                                         char ***values) {
  // El handler D-Bus itera names[i] sin NULL-check (gtkatspitext.c —
  // GetDefaultAttributes/GetDefaultAttributeSet): NULL → SEGV.
  *names = g_new0(char *, 1);
  *values = g_new0(char *, 1);
}

static void skiaA11yTextInit(GtkAccessibleTextInterface *iface) {
  iface->get_contents = a11yTextGetContents;
  iface->get_contents_at = a11yTextGetContentsAt;
  iface->get_caret_position = a11yTextGetCaretPosition;
  iface->get_selection = a11yTextGetSelection;
  iface->get_attributes = a11yTextGetAttributes;
  iface->get_default_attributes = a11yTextGetDefaultAttributes;
}

// ── ElurSkiaArea — el canvas que injerta el árbol virtual ──────────
// Subclase de GtkDrawingArea cuyo get_first_accessible_child devuelve
// la raíz virtual: el árbol AT-SPI la descubre por enumeración vfunc
// pura (sin context-stored parents/siblings — esas rutas privadas de
// gtkaccessible.c disparan un unref que desecha el widget bajo bus
// atspi activo; medido: g_object_unref en update_next_accessible_sibling
// acababa en dispose en cadena del área → use-after-free).
typedef struct _ElurSkiaArea ElurSkiaArea;
typedef struct {
  GtkDrawingAreaClass parent_class;
} ElurSkiaAreaClass;
struct _ElurSkiaArea {
  GtkDrawingArea parent_instance;
  elur::SkiaA11y *mgr;
};

#define ELUR_TYPE_SKIA_AREA (elur_skia_area_get_type())
#define ELUR_SKIA_AREA(o)                                                      \
  (G_TYPE_CHECK_INSTANCE_CAST((o), ELUR_TYPE_SKIA_AREA, ElurSkiaArea))
GType elur_skia_area_get_type(void);

static void skiaAreaAccessibleInit(GtkAccessibleInterface *iface);

G_DEFINE_TYPE_WITH_CODE(ElurSkiaArea, elur_skia_area, GTK_TYPE_DRAWING_AREA,
                        G_IMPLEMENT_INTERFACE(GTK_TYPE_ACCESSIBLE,
                                              skiaAreaAccessibleInit))

static void elur_skia_area_class_init(ElurSkiaAreaClass *) {}
static void elur_skia_area_init(ElurSkiaArea *self) { self->mgr = nullptr; }

static GtkAccessible *skiaAreaFirstChild(GtkAccessible *acc) {
  ElurSkiaArea *self = ELUR_SKIA_AREA(acc);
  if (!self->mgr)
    return nullptr;
  void *c = self->mgr->firstRootAcc();
  return c ? GTK_ACCESSIBLE(g_object_ref(G_OBJECT(c))) : nullptr;
}

static void skiaAreaAccessibleInit(GtkAccessibleInterface *iface) {
  // Solo first_child — el resto de vfuncs quedan heredados del
  // impl GtkWidget del padre (parent/siblings/bounds de widget).
  iface->get_first_accessible_child = skiaAreaFirstChild;
}

GtkWidget *elur_skia_area_new(void) {
  return GTK_WIDGET(g_object_new(elur_skia_area_get_type(), nullptr));
}

// ── ElurSkiaGlArea — mismo injerto accesible sobre GtkGLArea ──────
// Backend GPU opt-in (fase 4). Idéntico layout {parent, mgr} para que
// set_a11y/shutdown sirvan a cualquiera de las dos superficies.
typedef struct _ElurSkiaGlArea ElurSkiaGlArea;
typedef struct {
  GtkGLAreaClass parent_class;
} ElurSkiaGlAreaClass;
struct _ElurSkiaGlArea {
  GtkGLArea parent_instance;
  elur::SkiaA11y *mgr;
};

#define ELUR_TYPE_SKIA_GLAREA (elur_skia_glarea_get_type())
#define ELUR_SKIA_GLAREA(o)                                                    \
  (G_TYPE_CHECK_INSTANCE_CAST((o), ELUR_TYPE_SKIA_GLAREA, ElurSkiaGlArea))
GType elur_skia_glarea_get_type(void);

static void skiaGlAreaAccessibleInit(GtkAccessibleInterface *iface);

G_DEFINE_TYPE_WITH_CODE(ElurSkiaGlArea, elur_skia_glarea, GTK_TYPE_GL_AREA,
                        G_IMPLEMENT_INTERFACE(GTK_TYPE_ACCESSIBLE,
                                              skiaGlAreaAccessibleInit))

static void elur_skia_glarea_class_init(ElurSkiaGlAreaClass *) {}
static void elur_skia_glarea_init(ElurSkiaGlArea *self) { self->mgr = nullptr; }

static GtkAccessible *skiaGlAreaFirstChild(GtkAccessible *acc) {
  ElurSkiaGlArea *self = ELUR_SKIA_GLAREA(acc);
  if (!self->mgr)
    return nullptr;
  void *c = self->mgr->firstRootAcc();
  return c ? GTK_ACCESSIBLE(g_object_ref(G_OBJECT(c))) : nullptr;
}

static void skiaGlAreaAccessibleInit(GtkAccessibleInterface *iface) {
  iface->get_first_accessible_child = skiaGlAreaFirstChild;
}

GtkWidget *elur_skia_glarea_new(void) {
  return GTK_WIDGET(g_object_new(elur_skia_glarea_get_type(), nullptr));
}

void elur_skia_area_set_a11y(GtkWidget *area, elur::SkiaA11y *mgr) {
  if (G_TYPE_CHECK_INSTANCE_TYPE(G_OBJECT(area), ELUR_TYPE_SKIA_GLAREA))
    ELUR_SKIA_GLAREA(area)->mgr = mgr;
  else
    ELUR_SKIA_AREA(area)->mgr = mgr;
}

namespace elur {

static bool dbg() { return getenv("ELUR_DEBUG") != nullptr; }

void SkiaA11y::init(GtkWidget *area, skia::SkiaTree *tree) {
  area_ = area;
  tree_ = tree;
  elur_skia_area_set_a11y(area, this);
}

void SkiaA11y::shutdown() {
  if (drainSrc_) {
    g_source_remove(drainSrc_);
    drainSrc_ = 0;
  }
  pending_.clear();
  // El widget sobrevive al manager en el teardown — su vfunc de
  // first_child desreferencia mgr si queda colgando.
  if (area_)
    elur_skia_area_set_a11y(area_, nullptr);
  for (auto &kv : accs_)
    g_object_unref(kv.second);
  accs_.clear();
}

void SkiaA11y::announced(int id) { pending_.erase(id); }

void SkiaA11y::setFocused(int id, bool f) {
  if (f)
    focusedId_ = id;
  else if (focusedId_ == id)
    focusedId_ = 0;
  auto it = accs_.find(id);
  if (it != accs_.end())
    ELUR_SKIA_A11Y(it->second)->focused = f;
}

static gboolean skiaA11yDrainTick(gpointer ud) {
  static_cast<SkiaA11y *>(ud)->drainPending();
  return G_SOURCE_REMOVE;
}

void SkiaA11y::armDrain() {
  if (!draining_ && !pending_.empty() && !drainSrc_) {
    drainCount_ = 0;
    drainSrc_ = g_timeout_add(120, skiaA11yDrainTick, this);
  }
}

void SkiaA11y::drainPending() {
  draining_ = true;
  drainSrc_ = 0;
  std::vector<int> ids(pending_.begin(), pending_.end());
  for (int id : ids) {
    auto ni = tree_->nodes.find(id);
    auto it = accs_.find(id);
    if (ni == tree_->nodes.end() || it == accs_.end() ||
        ni->second.absorbedBy || ELUR_SKIA_A11Y(it->second)->hidden) {
      pending_.erase(id);
      continue;
    }
    childLinked(id); // re-injerta+flap; la señal borra los que emiten
  }
  draining_ = false;
  if (!pending_.empty() && ++drainCount_ < 50)
    drainSrc_ = g_timeout_add(120, skiaA11yDrainTick, this);
}

int SkiaA11y::naturalRole(const std::string &type) const {
  if (type == "button")
    return GTK_ACCESSIBLE_ROLE_BUTTON;
  if (type == "text")
    return GTK_ACCESSIBLE_ROLE_LABEL;
  if (type == "text-input")
    return GTK_ACCESSIBLE_ROLE_TEXT_BOX;
  if (type == "switch")
    return GTK_ACCESSIBLE_ROLE_SWITCH;
  if (type == "slider")
    return GTK_ACCESSIBLE_ROLE_SLIDER;
  if (type == "image")
    return GTK_ACCESSIBLE_ROLE_IMG;
  // Contenedores: mismo rol que un GtkWidget sin rol explícito
  // (paridad views — el atspi lo expone como panel/filler).
  return GTK_ACCESSIBLE_ROLE_WIDGET;
}

void *SkiaA11y::ensure(int id) {
  auto it = accs_.find(id);
  if (it != accs_.end())
    return it->second;
  auto ni = tree_->nodes.find(id);
  if (ni == tree_->nodes.end())
    return nullptr;
  ElurSkiaA11y *a =
      ELUR_SKIA_A11Y(g_object_new(elur_skia_a11y_get_type(), nullptr));
  a->mgr = this;
  a->id = id;
  if (dbg())
    fprintf(stderr, "[a11y] ensure id=%d type=%s\n", id,
            ni->second.type.c_str());
  a->role = naturalRole(ni->second.type);
  const std::string &t = ni->second.type;
  a->focusable =
      t == "button" || t == "text-input" || t == "switch" || t == "slider";
  a->focused = id == focusedId_; // puede materializar tras el foco
  accs_[id] = a;
  // Paridad GtkLabel: el name de un text es su propio texto desde la
  // materialización (el acc puede nacer tras un set-text anterior).
  if (t == "text" && !ni->second.text.empty())
    gtk_accessible_update_property(GTK_ACCESSIBLE(a),
                                   GTK_ACCESSIBLE_PROPERTY_LABEL,
                                   ni->second.text.c_str(), -1);
  return a;
}

void SkiaA11y::add(int id) { ensure(id); }

void SkiaA11y::childLinked(int childId) {
  auto ni = tree_->nodes.find(childId);
  if (ni == tree_->nodes.end())
    return;
  auto it = accs_.find(childId);
  if (it == accs_.end())
    return;
  ElurSkiaA11y *a = ELUR_SKIA_A11Y(it->second);
  if (!a->hidden && !ni->second.absorbedBy) {
    // NO set_accessible_parent: un accessible_parent almacenado hace
    // que get_next_accessible_sibling devuelva el sibling almacenado
    // (inexistente) en vez del vfunc — la enumeración truncaba cada
    // padre a su primer hijo. La realización llega por la propia
    // enumeración del registry (GetChildren realiza cada ctx que
    // sirve); el drenaje re-dispara los flaps silenciosos hasta que
    // su ctx se realiza — el bootstrap lo da el área, widget cuyo ctx
    // se realiza al primer walk de la ventana.
    pending_.insert(childId);
    announceStructure(childId);
    armDrain();
  }
  // Si el enlace absorbió al hijo (button), su texto es el name del
  // padre — paridad GtkButton(label=…): el hijo no sale al AT.
  if (!ni->second.absorbedBy)
    return;
  auto pi = tree_->nodes.find(ni->second.absorbedBy);
  if (pi != tree_->nodes.end())
    if (void *p = accFor(pi->first))
      gtk_accessible_update_property(GTK_ACCESSIBLE(p),
                                     GTK_ACCESSIBLE_PROPERTY_LABEL,
                                     pi->second.absorbedText.c_str(), -1);
}

void SkiaA11y::childUnlinked(int childId) {
  auto ni = tree_->nodes.find(childId);
  if (ni == tree_->nodes.end())
    return;
  // Sin padre ni raíz = aún no está en el AT (nodo recién creado) —
  // no hay nada que retirar.
  if (!ni->second.parent && std::find(tree_->roots.begin(), tree_->roots.end(),
                                      childId) == tree_->roots.end())
    return;
  void *v = accFor(childId); // nullptr si nunca estuvo en el AT
  if (!v)
    return;
  ElurSkiaA11y *a = ELUR_SKIA_A11Y(v);
  if (!a->atctx)
    return;
  // REMOVED llega al padre aún intacto vía el cambio de HIDDEN — la
  // notificación estructural solo existe por esta vía en API pública.
  gtk_accessible_update_state(GTK_ACCESSIBLE(a), GTK_ACCESSIBLE_STATE_HIDDEN,
                              TRUE, -1);
  pending_.erase(childId);
}

void *SkiaA11y::firstRootAcc() {
  for (int r : tree_->roots) {
    void *a = accFor(r);
    if (a)
      return a;
  }
  return nullptr;
}

void SkiaA11y::collectSubtree(int id, std::vector<int> &out) {
  auto ni = tree_->nodes.find(id);
  if (ni == tree_->nodes.end())
    return;
  out.push_back(id);
  for (int c : ni->second.children)
    collectSubtree(c, out);
}

void SkiaA11y::remove(int id) {
  std::vector<int> ids;
  collectSubtree(id, ids);
  for (int c : ids) {
    pending_.erase(c);
    auto it = accs_.find(c);
    if (it == accs_.end())
      continue;
    ElurSkiaA11y *a = ELUR_SKIA_A11Y(it->second);
    // REMOVED llega al padre vía el cambio de HIDDEN (el atspi lo
    // deriva) — el árbol aún está intacto en este punto.
    if (a->atctx)
      gtk_accessible_update_state(GTK_ACCESSIBLE(a),
                                  GTK_ACCESSIBLE_STATE_HIDDEN, TRUE, -1);
    g_object_unref(a);
    accs_.erase(it);
  }
}

void *SkiaA11y::accFor(int id) {
  auto it = accs_.find(id);
  if (it == accs_.end())
    return nullptr;
  ElurSkiaA11y *a = ELUR_SKIA_A11Y(it->second);
  if (a->hidden)
    return nullptr;
  // Hijos absorbidos (button) — su acc existe pero no sale al AT:
  // paridad views, donde el absorbido no materializa widget.
  auto ni = tree_->nodes.find(id);
  if (ni != tree_->nodes.end() && ni->second.absorbedBy)
    return nullptr;
  return a;
}

void *SkiaA11y::parentAcc(int id) {
  auto ni = tree_->nodes.find(id);
  if (ni == tree_->nodes.end())
    return nullptr;
  int p = ni->second.parent;
  while (p) {
    void *a = accFor(p);
    if (a)
      return a;
    auto pi = tree_->nodes.find(p);
    if (pi == tree_->nodes.end())
      break;
    p = pi->second.parent;
  }
  // Sin ancestro accesible: la raíz virtual cuelga del propio área —
  // es su first_accessible_child por el vfunc de ElurSkiaArea.
  return GTK_ACCESSIBLE(area_);
}

// Primer acc del subárbol de `id` en orden de documento, sin contar el
// propio id — los descendientes de nodos no-accesibles se aplanan.
static void *firstAccDescendant(SkiaA11y *self, skia::SkiaTree *tree, int id) {
  auto ni = tree->nodes.find(id);
  if (ni == tree->nodes.end())
    return nullptr;
  for (int c : ni->second.children) {
    if (void *a = self->accFor(c))
      return a;
    if (void *a = firstAccDescendant(self, tree, c))
      return a;
  }
  return nullptr;
}

void *SkiaA11y::firstChildAcc(int id) {
  return firstAccDescendant(this, tree_, id);
}

void *SkiaA11y::nextSiblingAcc(int id) {
  auto ni = tree_->nodes.find(id);
  if (ni == tree_->nodes.end())
    return nullptr;
  int cur = id;
  for (;;) {
    const std::vector<int> *sibs = nullptr;
    int parent = 0;
    auto ci = tree_->nodes.find(cur);
    if (ci == tree_->nodes.end())
      return nullptr;
    parent = ci->second.parent;
    if (parent) {
      auto pi = tree_->nodes.find(parent);
      if (pi == tree_->nodes.end())
        return nullptr;
      sibs = &pi->second.children;
    } else {
      sibs = &tree_->roots;
    }
    auto it = std::find(sibs->begin(), sibs->end(), cur);
    if (it == sibs->end())
      return nullptr;
    for (++it; it != sibs->end(); ++it) {
      if (void *a = accFor(*it))
        return a;
      if (void *a = firstAccDescendant(this, tree_, *it))
        return a;
    }
    // Sin más hermanos accesibles a este nivel: si el padre tiene acc
    // propio, el nodo era su último hijo accesible → fin; si no, el
    // padre se aplasta y los hermanos siguen un nivel arriba.
    if (!parent || accFor(parent))
      return nullptr;
    cur = parent;
  }
}

bool SkiaA11y::absPos(int id, float &ax, float &ay) const {
  auto ni = tree_->nodes.find(id);
  if (ni == tree_->nodes.end() || !ni->second.hasRect)
    return false;
  ax = ni->second.rx;
  ay = ni->second.ry;
  int p = ni->second.parent;
  while (p) {
    auto pi = tree_->nodes.find(p);
    if (pi == tree_->nodes.end())
      break;
    ax += pi->second.rx - pi->second.scrollX;
    ay += pi->second.ry - pi->second.scrollY;
    p = pi->second.parent;
  }
  return true;
}

bool SkiaA11y::bounds(int id, int &x, int &y, int &w, int &h) {
  auto ni = tree_->nodes.find(id);
  if (ni == tree_->nodes.end() || !ni->second.hasRect)
    return false;
  float ax, ay;
  if (!absPos(id, ax, ay))
    return false;
  // get_bounds es en espacio del padre accesible — el ancestro acc
  // más cercano (o el contenedor del área para raíces, ~origen 0,0).
  float px = 0, py = 0;
  int p = ni->second.parent;
  while (p) {
    void *a = accFor(p);
    if (a) {
      absPos(p, px, py);
      break;
    }
    auto pi = tree_->nodes.find(p);
    if (pi == tree_->nodes.end())
      break;
    p = pi->second.parent;
  }
  x = (int)(ax - px + 0.5f);
  y = (int)(ay - py + 0.5f);
  w = (int)(ni->second.rw + 0.5f);
  if (dbg())
    fprintf(stderr,
            "[a11y] bounds id=%d rel=(%d,%d %dx%d) abs=(%.0f,%.0f) "
            "pabs=(%.0f,%.0f) rect=(%.0f,%.0f %.0fx%.0f)\n",
            id, x, y, w, (int)(ni->second.rh + 0.5f), ax, ay, px, py,
            ni->second.rx, ni->second.ry, ni->second.rw, ni->second.rh);
  h = (int)(ni->second.rh + 0.5f);
  return true;
}

void SkiaA11y::announceStructure(int id) {
  auto it = accs_.find(id);
  if (it == accs_.end())
    return;
  // El acc existe pero no está en el AT (hidden semántico, absorbido):
  // anunciarlo generaría un refetch sin cambio visible.
  auto ni = tree_->nodes.find(id);
  if (ni == tree_->nodes.end() || ni->second.absorbedBy)
    return;
  GtkAccessible *acc = GTK_ACCESSIBLE(it->second);
  if (ELUR_SKIA_A11Y(acc)->hidden)
    return;
  if (dbg())
    fprintf(stderr, "[a11y] announce id=%d hidden=%d\n", id,
            (int)ELUR_SKIA_A11Y(acc)->hidden);
  // Transición HIDDEN true→false = ChildrenChanged(ADDED) sobre el
  // padre (el contexto atspi lo deriva del cambio de estado — la única
  // vía de notificación estructural en la API pública de GTK4).
  gtk_accessible_update_state(acc, GTK_ACCESSIBLE_STATE_HIDDEN, TRUE, -1);
  gtk_accessible_update_state(acc, GTK_ACCESSIBLE_STATE_HIDDEN, FALSE, -1);
}

std::string SkiaA11y::textContent(int id) const {
  const skia::SkiaNode *n = nodeFor(id);
  if (!n)
    return {};
  if (n->type == "text-input") {
    auto it = n->props.find("value");
    return it != n->props.end() ? it->second : std::string();
  }
  // Paridad GtkButton: su AccessibleText reporta el label — en el
  // árbol ese texto vive absorbido del hijo text.
  if (n->type == "button")
    return n->absorbedText;
  return n->type == "text" ? n->text : std::string();
}

const skia::SkiaNode *SkiaA11y::nodeFor(int id) const {
  auto ni = tree_->nodes.find(id);
  return ni == tree_->nodes.end() ? nullptr : &ni->second;
}

void SkiaA11y::textChanged(int id) {
  auto it = accs_.find(id);
  if (it == accs_.end())
    return;
  ElurSkiaA11y *a = ELUR_SKIA_A11Y(it->second);
  auto ni = tree_->nodes.find(id);
  if (ni == tree_->nodes.end())
    return;
  // Paridad GtkLabel: el accessible-name de un text es su propio
  // texto — `label` no lo sobrescribe (documentado en el TCK).
  if (ni->second.type == "text") {
    gtk_accessible_update_property(GTK_ACCESSIBLE(a),
                                   GTK_ACCESSIBLE_PROPERTY_LABEL,
                                   ni->second.text.c_str(), -1);
    guint len = g_utf8_strlen(ni->second.text.c_str(), -1);
    gtk_accessible_text_update_contents(
        GTK_ACCESSIBLE_TEXT(a), GTK_ACCESSIBLE_TEXT_CONTENT_CHANGE_INSERT, 0,
        len);
    // Absorbido por un button: el texto vive en el name del padre.
    if (ni->second.absorbedBy)
      if (void *p = accFor(ni->second.absorbedBy))
        if (auto pi = tree_->nodes.find(ni->second.absorbedBy);
            pi != tree_->nodes.end())
          gtk_accessible_update_property(GTK_ACCESSIBLE(p),
                                         GTK_ACCESSIBLE_PROPERTY_LABEL,
                                         pi->second.absorbedText.c_str(), -1);
  }
  if (!a->liveLevel || a->hidden)
    return;
  gtk_accessible_announce(GTK_ACCESSIBLE(a), ni->second.text.c_str(),
                          a->liveLevel > 1
                              ? GTK_ACCESSIBLE_ANNOUNCEMENT_PRIORITY_HIGH
                              : GTK_ACCESSIBLE_ANNOUNCEMENT_PRIORITY_MEDIUM);
}

void SkiaA11y::applyAs(int id, const std::string &s) {
  // Paridad views/Android: solo h1–h6 materializan rol heading; el
  // resto de etiquetas se ignora (documentado en applyProp del
  // aplicador views — `as` llega por set-prop, no por update-semantics).
  if (s.size() != 2 || s[0] != 'h' || s[1] < '1' || s[1] > '6')
    return;
  void *v = ensure(id);
  if (!v)
    return;
  ElurSkiaA11y *a = ELUR_SKIA_A11Y(v);
  if (a->role != GTK_ACCESSIBLE_ROLE_HEADING) {
    a->role = GTK_ACCESSIBLE_ROLE_HEADING;
    g_object_notify(G_OBJECT(a), "accessible-role");
    g_clear_object(&a->atctx); // el rol vive en el ctx → recrear
  }
  gtk_accessible_update_property(GTK_ACCESSIBLE(a),
                                 GTK_ACCESSIBLE_PROPERTY_ROLE_DESCRIPTION,
                                 s.c_str(), -1);
}

// Mismo vocabulario que Applicator::applySemantics (ADR-0117) — cada
// clave materializa en el acc virtual con las mismas funciones
// públicas; sin widgets que actualizar (el acc ES el objeto AT).
void SkiaA11y::apply(int id, const std::string &key, bool isNull,
                     const std::string &s, double num, bool b) {
  GtkAccessible *acc = GTK_ACCESSIBLE(ensure(id));
  if (!acc)
    return;
  ElurSkiaA11y *a = ELUR_SKIA_A11Y(acc);
  auto ni = tree_->nodes.find(id);
  if (ni == tree_->nodes.end())
    return;
  const std::string &type = ni->second.type;

  if (key == "label") {
    // Paridad GtkLabel: en un nodo `text` el name es su propio texto —
    // `label` no lo sobrescribe (gap de plataforma del propio GTK,
    // replicado aquí para que el TCK valga a ambos carriles).
    if (type == "text") {
      gtk_accessible_update_property(acc, GTK_ACCESSIBLE_PROPERTY_LABEL,
                                     ni->second.text.c_str(), -1);
    } else if (isNull)
      gtk_accessible_reset_property(acc, GTK_ACCESSIBLE_PROPERTY_LABEL);
    else
      gtk_accessible_update_property(acc, GTK_ACCESSIBLE_PROPERTY_LABEL,
                                     s.c_str(), -1);
  } else if (key == "accessible") {
    if (isNull || b) {
      if (a->hidden) {
        a->hidden = false;
        gtk_accessible_update_state(acc, GTK_ACCESSIBLE_STATE_HIDDEN, FALSE,
                                    -1);
      }
    } else if (!a->hidden) {
      gtk_accessible_update_state(acc, GTK_ACCESSIBLE_STATE_HIDDEN, TRUE, -1);
      a->hidden = true;
    }
  } else if (key == "role") {
    if (isNull) {
      gtk_accessible_reset_property(acc,
                                    GTK_ACCESSIBLE_PROPERTY_ROLE_DESCRIPTION);
      if (a->role != naturalRole(type)) {
        a->role = naturalRole(type);
        g_clear_object(&a->atctx); // el rol vive en el ctx → recrear
      }
    } else {
      GtkAccessibleRole r;
      if (elurAriaRole(s, r) && (int)r != a->role) {
        a->role = r;
        g_object_notify(G_OBJECT(a), "accessible-role");
        g_clear_object(&a->atctx);
      }
      gtk_accessible_update_property(
          acc, GTK_ACCESSIBLE_PROPERTY_ROLE_DESCRIPTION, s.c_str(), -1);
    }
  } else if (key == "live") {
    a->liveLevel = isNull ? 0 : s == "assertive" ? 2 : s == "polite" ? 1 : 0;
  } else if (key == "checked") {
    // Paridad views: materializa el control Y el estado AT — el
    // checked visual del switch/slider vive en props del árbol.
    if (type == "switch" && !isNull) {
      tree_->setProp(id, "checked", s != "mixed" && b ? "true" : "false");
      gtk_widget_queue_draw(area_);
    }
    if (isNull)
      gtk_accessible_reset_state(acc, GTK_ACCESSIBLE_STATE_CHECKED);
    else
      gtk_accessible_update_state(acc, GTK_ACCESSIBLE_STATE_CHECKED,
                                  s == "mixed" ? GTK_ACCESSIBLE_TRISTATE_MIXED
                                  : b          ? GTK_ACCESSIBLE_TRISTATE_TRUE
                                               : GTK_ACCESSIBLE_TRISTATE_FALSE,
                                  -1);
  } else if (key == "selected") {
    if (isNull)
      gtk_accessible_reset_state(acc, GTK_ACCESSIBLE_STATE_SELECTED);
    else
      gtk_accessible_update_state(acc, GTK_ACCESSIBLE_STATE_SELECTED,
                                  b ? TRUE : FALSE, -1);
  } else if (key == "disabled") {
    if (isNull)
      gtk_accessible_reset_state(acc, GTK_ACCESSIBLE_STATE_DISABLED);
    else
      gtk_accessible_update_state(acc, GTK_ACCESSIBLE_STATE_DISABLED,
                                  b ? TRUE : FALSE, -1);
  } else if (key == "hint") {
    if (isNull)
      gtk_accessible_reset_property(acc, GTK_ACCESSIBLE_PROPERTY_DESCRIPTION);
    else
      gtk_accessible_update_property(acc, GTK_ACCESSIBLE_PROPERTY_DESCRIPTION,
                                     s.c_str(), -1);
  } else if (key == "focused") {
    a->focused = !isNull && b;
    // platform_changed no tiene emit público en GTK4 — el AT lee
    // FOCUSED bajo demanda (gap hasta la cadena de foco).
  } else if (key == "focusable") {
    bool def = type == "text-input" || type == "button" || type == "switch" ||
               type == "slider";
    a->focusable = isNull ? def : b;
  } else if (key == "expanded") {
    if (isNull)
      gtk_accessible_reset_state(acc, GTK_ACCESSIBLE_STATE_EXPANDED);
    else
      gtk_accessible_update_state(acc, GTK_ACCESSIBLE_STATE_EXPANDED,
                                  b ? TRUE : FALSE, -1);
    // La acción expand/collapse derivada (ADR-0190) necesita el muxer
    // GAction — sin iface Action para no-widgets en el atspi (gap).
  } else if (key == "invalid") {
    GtkAccessibleInvalidState inv =
        isNull            ? GTK_ACCESSIBLE_INVALID_FALSE
        : s == "grammar"  ? GTK_ACCESSIBLE_INVALID_GRAMMAR
        : s == "spelling" ? GTK_ACCESSIBLE_INVALID_SPELLING
        : b               ? GTK_ACCESSIBLE_INVALID_TRUE
                          : GTK_ACCESSIBLE_INVALID_FALSE;
    gtk_accessible_update_state(acc, GTK_ACCESSIBLE_STATE_INVALID, inv, -1);
  } else if (key == "required") {
    if (isNull)
      gtk_accessible_reset_property(acc, GTK_ACCESSIBLE_PROPERTY_REQUIRED);
    else
      gtk_accessible_update_property(acc, GTK_ACCESSIBLE_PROPERTY_REQUIRED,
                                     b ? TRUE : FALSE, -1);
  } else if (key == "valueMin" || key == "valueMax" || key == "valueNow") {
    GtkAccessibleProperty p =
        key == "valueMin"   ? GTK_ACCESSIBLE_PROPERTY_VALUE_MIN
        : key == "valueMax" ? GTK_ACCESSIBLE_PROPERTY_VALUE_MAX
                            : GTK_ACCESSIBLE_PROPERTY_VALUE_NOW;
    if (isNull)
      gtk_accessible_reset_property(acc, p);
    else
      gtk_accessible_update_property(acc, p, num, -1);
  } else if (key == "valueText") {
    if (isNull)
      gtk_accessible_reset_property(acc, GTK_ACCESSIBLE_PROPERTY_VALUE_TEXT);
    else
      gtk_accessible_update_property(acc, GTK_ACCESSIBLE_PROPERTY_VALUE_TEXT,
                                     s.c_str(), -1);
  } else if (key == "actions") {
    // org.a11y.atspi.Action solo se registra para accessibles con
    // Action vtable (widgets con muxer — gtkatspicontext.c); un
    // GObject puro no la obtiene. Gap declarado: las acciones AT del
    // carril Skia esperan decisión de diseño (muxer externo o acción
    // sintética). Warn explícito — nunca silencio.
    static bool warned = false;
    if (!warned) {
      warned = true;
      g_warning("[skia] semantics 'actions' sin soporte en el carril "
                "Skia (AT-SPI Action requiere widget)");
    }
  } else {
    static std::unordered_set<std::string> seen;
    if (seen.insert(key).second)
      g_warning("[skia] semantics desconocida: %s", key.c_str());
  }
}

} // namespace elur

#else
// Build stub — el símbolo existe para que main.cpp compile; wantSkia
// es falso sin la lib así que el área retornada no llega a usarse.
GtkWidget *elur_skia_area_new(void) { return gtk_drawing_area_new(); }
GtkWidget *elur_skia_glarea_new(void) { return gtk_drawing_area_new(); }
#endif // ELUR_HAS_SKIA
