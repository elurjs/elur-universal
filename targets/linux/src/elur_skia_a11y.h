// elur_skia_a11y.h — árbol AT-SPI virtual del carril Skia (fase 2,
// ADR-0193 / propuesta skia-renderer-arbol).
//
// El carril views materializa la semántica en el GtkAccessible de cada
// widget real; en el carril Skia no hay widgets — cada nodo obtiene un
// ElurSkiaA11y: GObject que implementa la interfaz GtkAccessible con
// padre/hijos/hermanos derivados del árbol virtual (proyección: los
// ancestros sin acc se aplastan — el padre accesible es el ancestro
// accesible más cercano, paridad con el aplanado AT de nodos NONE).
//
// Injerto con el árbol de widgets: la raíz virtual es el
// first_accessible_child del área misma (ElurSkiaArea — subclase de
// GtkDrawingArea que lo resuelve por vfunc pura). NO se usa
// set_accessible_parent/update_next_accessible_sibling: el unref
// interno de esas rutas dispara un dispose en cadena que mata el
// widget bajo bus atspi activo (medido en gdb — use-after-free del
// área reasignada a un JSContext).
//
// Notificaciones: add/remove se emiten alternando
// GTK_ACCESSIBLE_STATE_HIDDEN por API pública — el contexto atspi
// deriva ChildrenChanged del cambio de HIDDEN. Los cambios de
// plataforma (foco) y bounds no tienen emit público en GTK4
// (gtk_accessible_platform_changed/bounds_changed son privados) —
// ATs consultan bajo demanda; gap declarado hasta la cadena de foco.
//
// Estado semántico por nodo vive aquí (accs_), no en el SkiaTree —
// el árbol compartido queda puro visual.
#pragma once

#include <gtk/gtk.h>

// ElurSkiaArea — GtkDrawingArea cuyo get_first_accessible_child
// devuelve la raíz virtual del árbol Skia (injerto por vfunc pura —
// nada de set_accessible_parent/update_next_accessible_sibling: el
// unref interno de esas rutas dispara un dispose en cadena que mata el
// widget bajo bus atspi activo). main.cpp la crea en lugar de
// gtk_drawing_area_new() cuando el carril es Skia. Existe en ambos
// builds — en el stub devuelve un GtkDrawingArea plano (wantSkia es
// falso ahí, así que el área ni se usa).
GtkWidget *elur_skia_area_new(void);

// ElurSkiaGlArea — la misma injerta accesible pero sobre GtkGLArea
// para el backend GPU opt-in (fase 4). Mismo layout de instancia:
// mgr al final, igual que ElurSkiaArea.
GtkWidget *elur_skia_glarea_new(void);

// Solo existe contenido cuando el carril Skia compila (lib presente)
// — el manager es un TU vacío en el build stub, igual que
// elur_skia_app.cpp.
#if ELUR_HAS_SKIA

#include <string>
#include <unordered_map>
#include <unordered_set>
#include <vector>

#include "native/skia-tree/elur_skia_tree.h"

namespace elur {
class SkiaA11y;
} // namespace elur

void elur_skia_area_set_a11y(GtkWidget *area, elur::SkiaA11y *mgr);

namespace elur {

// Manager del árbol virtual — lo posee el SkiaApplicator.
class SkiaA11y {
public:
  void init(GtkWidget *area, skia::SkiaTree *tree);
  void shutdown();

  // Ciclo de vida del acc espejo del nodo (create/delete-node del DL).
  void add(int id);
  // Tras insert/move-child: notifica ChildrenChanged(ADDED) sobre el
  // padre accesible YA enlazado — el registry atspi cachea el árbol y
  // solo refetchea cuando llega el evento; emitirlo en create-node
  // (antes del enlace) dejaba el caché en el esqueleto de widgets.
  void childLinked(int childId);
  // Antes de tree_.removeChild: ChildrenChanged(REMOVED) sobre el
  // padre aún intacto — después ya no se podría resolver.
  void childUnlinked(int childId);
  // Primer acc de una raíz del DL — el first_child del área.
  void *firstRootAcc();
  // Llamar ANTES de tree_.deleteNode — recorre el subárbol intacto
  // para retirar los accs con notificación REMOVED.
  void remove(int id);
  // update-semantics: aplica la clave sobre el acc del nodo con el
  // mismo vocabulario que el carril views (ADR-0117); null retira.
  void apply(int id, const std::string &key, bool isNull,
             const std::string &str, double num, bool b);
  // Prop `as` (set-prop, no semantics): h1–h6 → rol heading +
  // role-description — paridad del aplicador views/Android.
  void applyAs(int id, const std::string &s);
  // update-text: anuncia live regions (gtk_accessible_announce) y
  // refresca el name del nodo text (paridad GtkLabel: name = texto).
  void textChanged(int id);
  // Foco virtual (fase 2): el acc lee FOCUSED bajo demanda desde este
  // flag — platform_changed no tiene emit público en GTK4.
  void setFocused(int id, bool f);

  // Contenido textual del nodo para la iface GtkAccessibleText:
  // text → n.text, text-input → props["value"], resto → vacío.
  std::string textContent(int id) const;
  // Acceso al nodo del árbol (o nullptr) — para los vfuncs del GObject.
  const skia::SkiaNode *nodeFor(int id) const;

  // Consultas para los vfuncs del GObject (resolución perezosa sobre
  // el árbol — siempre reflejan el estado actual).
  void *accFor(int id);         // ElurSkiaA11y* o nullptr
  void *parentAcc(int id);      // acc ancestro o fixed del area
  void *firstChildAcc(int id);  // primer acc descendiente
  void *nextSiblingAcc(int id); // siguiente acc en orden doc
  bool bounds(int id, int &x, int &y, int &w, int &h);
  void announceStructure(int id); // toggle HIDDEN → ChildrenChanged
  // La señal state-change del ctx lo llama al primer emit real —
  // certifica que el acc publica eventos por D-Bus (ctx realizado).
  void announced(int id);
  // Re-intenta injerto+flap de los pendientes — callback del timer.
  void drainPending();

private:
  GtkWidget *area_ = nullptr; // ElurSkiaArea del carril
  skia::SkiaTree *tree_ = nullptr;
  int focusedId_ = 0;                    // foco virtual — ensure lo hereda
  std::unordered_map<int, void *> accs_; // id → ElurSkiaA11y* (owned)
  // Nodos injertados cuyo ADDED aún no se confirmó emitido — el
  // flap es no-op mientras el ctx propio no esté realizado, y la
  // realización llega por la cadena padre→hijo o por enumeración
  // del registry; el drenaje reintenta hasta que la señal
  // state-change del propio ctx los certifique.
  std::unordered_set<int> pending_;
  guint drainSrc_ = 0;
  int drainCount_ = 0;
  bool draining_ = false;
  void armDrain();

  void *ensure(int id);
  int naturalRole(const std::string &type) const;
  bool absPos(int id, float &ax, float &ay) const;
  void collectSubtree(int id, std::vector<int> &out);
};

} // namespace elur

#endif // ELUR_HAS_SKIA
