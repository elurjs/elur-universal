// elur_applicator.h — aplicador puro del host Linux (ADR-0003):
// DisplayOp → widgets GTK4 + árbol Yoga espejo + eventos → __elur_*.
//
// Modelo de threading: single-thread (hilo GTK = hilo JS, ADR-0158) —
// las ops se aplican síncronamente en flush(); la medida de hojas es
// directa (gtk_widget_measure in-process) sin collect→drain cross-hilo.
//
// Superficies: GtkFixed anidado por nodo contenedor — Yoga entrega
// left/top relativos al padre del árbol, gtk_fixed_move espera lo
// mismo. `scroll` lleva GtkScrolledWindow + GtkFixed interno (los
// hijos viven en el interno, el scroll es cromo del host — ADR-0159).
// `button` absorbe sus hijos como label (paridad con Android).
#pragma once

#include "elur_events.h"
#include "elur_modules.h"
#include "elur_renderer.h"
#include <functional>
#include <gtk/gtk.h>
#include <libsoup/soup.h>
#include <list>
#include <quickjs.h>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <vector>

namespace elur {

struct AppNode {
  int id = 0;
  std::string type;
  GtkWidget *w = nullptr;     // widget posicionado en el fixed del padre
  GtkWidget *inner = nullptr; // superficie para hijos (scroll→fixed interno)
  GtkCssProvider *css = nullptr;
  std::unordered_map<std::string, EventBind> events;
  std::unordered_map<std::string, std::string>
      visual; // estilo visual acumulado
  std::string text;
  bool alignSet = false;       // textAlign explícito — dir no lo pisa (CSS)
  int absorbedBy = 0;          // absorbido por un button (widget como label)
  bool suppressSignal = false; // set programático de value (sin evento user)
  bool motionCtl = false;      // GtkEventControllerMotion ya instalado
  bool ctxMenuGesture = false; // gesture click secundario ya instalado
  // ADR-0179 — un longPress disparado o un pan iniciado reclaman el
  // gesto; si GTK aún entrega el click del mismo gesto, no es press.
  // Se rearma en el siguiente press-begin (gesto de captura).
  bool suppressPress = false;
  bool pressReset = false;       // gesto de captura que rearma suppressPress
  bool longPressGesture = false; // GtkGestureLongPress ya instalado
  bool panGesture = false;       // GtkGestureDrag ya instalado
  bool pinchGesture = false;     // GtkGestureZoom ya instalado
  bool pinchStarted = false;     // primer scale-changed ya emitido
  bool panStarted = false;
  double panX0 = 0, panY0 = 0; // inicio del drag (relativo al widget)
  bool submitSignal = false;   // "activate" del entry ya conectado
  // maxlength en unidades UTF-16 (paridad web/android — GTK cuenta
  // code points, difieren fuera del BMP). 0 = sin límite; el enforce
  // lo hace el handler insert-text, no gtk_entry_set_max_length.
  int maxLenU16 = 0;
  bool insertBlock = false;    // reentrada del enforce insert-text
  // ADR-0216 multiline: GtkEntry no hace multilínea — al llegar
  // `multiline=true` se sustituye n.w por un GtkScrolledWindow con
  // GtkTextView (tv/buf abajo) y los paths de texto bifurcan por
  // `multiline`.
  bool multiline = false;
  GtkTextView *tv = nullptr;
  GtkTextBuffer *buf = nullptr;
  PangoLayout *meas = nullptr; // layout de medida propio (text/button)
  float lineHeight = 0;        // multiplicador unitless ADR-0140 (0 = ausente)
  float fontSizePx = 0;        // para lineHeight × fontSize
  // Padding del widget (port de applyLeafPadding Android): la hoja lo
  // inseta en su contenido y la medida lo suma — Yoga nunca lo duplica
  // (clearPadding en absorción / salto en hojas con measureFunc).
  std::unordered_map<std::string, float> padVals;
  float padL = 0, padT = 0, padR = 0, padB = 0;
  // ADR-0150 — sticky: pin al borde top del scroll ancestro por
  // re-posición en el GtkFixed padre sobre value-changed del
  // adjustment (mismo modelo que android translationY).
  bool sticky = false;
  float stickyTop = 0;
  float stickyBaseY = 0;
  float stickyShift = 0;
  bool stickyBaseValid = false;
  GtkWidget *stickyScroll = nullptr;
  bool stickyHooked = false;
  // overflow:hidden: ElurClip dentro de w + fixed interno (inner) que
  // recibe los hijos — el clip lo da GtkWidget:overflow sobre la caja.
  GtkWidget *clip = nullptr;
  // Última caja Yoga aplicada (x,y en el padre) — alimenta el clip y
  // re-emparenta hijos cuando el clip llega tras ellos.
  float layX = 0, layY = 0, layW = -1, layH = -1;
  // IME (ADR-0109): GtkIMContext propio alimentado en paralelo al
  // interno del entry — solo observa (nunca traga la tecla; el preedit
  // visual lo dibuja el IM interno). imComposing guía el deferral de
  // escrituras programáticas (imPending = última gana).
  GtkIMContext *im = nullptr;
  bool imComposing = false;
  // preedit-end ya visto pero "end" sin emitir — un commit tardío del
  // mismo dispatch lo gana con el texto real (orden GTK: preedit-end →
  // commit); sin commit (cancel) un idle lo emite con el buffer.
  bool imEndArmed = false;
  bool imHasPending = false;
  std::string imPending;
  // ADR-0147 — `spans`: rangos inline {start,end,style,href} ya
  // parseados (offsets UTF-16 sobre el texto RENDERIZADO). La
  // materialización corre en updateText y en la prop spans: attrs
  // Pango por rango + spanLinks para el hit-test de href.
  struct SpanLink {
    int bstart = 0, bend = 0; // bytes UTF-8 sobre gtk_label_get_text
    std::string url;
  };
  modules::Json spans; // Json::Arr — vacío/Null = sin spans activos
  // ADR-0131 — `stateStyle`: Json::Obj {pressed|hovered|focused|
  // selected|disabled → Style}. Se compila a reglas
  // `.elur-n<ID>:<pseudo>` en el mismo CssProvider del nodo — el
  // cambio de estado NO cruza el puente JS (paridad hoja gestionada
  // web / StateListDrawable Android).
  modules::Json stateStyle;
  // ADR-0020 — `draw` de nodo `canvas` (GtkDrawingArea + Cairo).
  modules::Json canvasDraw;
  // ADR-0038: partes de transform por clave (translateX/Y, scaleX/Y,
  // rotate) — números crudos, nunca serializados (la cadena perdería
  // el decimal bajo locale es_ES; mismo motivo que cssNum existe).
  std::unordered_map<std::string, double> transform;
  std::vector<SpanLink> spanLinks;
  bool spanGesture = false; // GtkGestureClick de href ya instalado
  bool spanMotion = false;  // EventControllerMotion de cursor-link
  // ADR-0023 — `animate`/`animate-exit`: spec serializada (Json). GTK
  // no tiene WAAPI: un tick propio interpola opacity + partes de
  // transform (animTf pisa las claves de `transform` al componer el
  // CSS). exitSpec corre sobre el widget zombie en exiting_ — el
  // remove-child lo retiene parenteado (overlay), igual que el
  // ViewOverlay de Android.
  modules::Json animSpec;
  modules::Json exitSpec;
  std::unordered_map<std::string, double> animTf;
  double baseOpacity = 1;   // opacity previa a la animación (fill:none)
  guint animTickId = 0;     // tick en vuelo (0 = ninguno)
  bool exitPending = false; // remove-child visto; falta delete-node
  // ADR-0071 — image `src`: identidad de request = src+bucket. imgSrc
  // guarda el src vigente: la entrega async solo aplica si sigue
  // coincidiendo (rebind supersede, nunca entrega fantasma). imgBytes
  // = bytes RGBA estimados de la textura entregada (presión live).
  std::string imgSrc;
  int imgBytes = 0;
  // ADR-0204 — `fallbackSrc` y estado del intento. Un fallo primario
  // reintenta una vez con imgFallback (imgUsingFallback); el evento
  // `error` solo se emite sin fallback o cuando el fallback también
  // falló. imgFailed permite re-armar al llegar fallbackSrc después
  // del fallo.
  std::string imgFallback;
  bool imgUsingFallback = false;
  bool imgFailed = false;
  // Último resultado (para replay de `load`/`error` cuando el attach
  // llega después de un decode síncrono local/data en el mismo batch).
  bool imgLoaded = false;
  int imgW = 0;
  int imgH = 0;
  bool imgLoadedFallback = false;
  bool imgFailedFallback = false;
  // P1.1 — estado de switch/scroll/list en GTK4.
  std::string switchVariant = "switch";
  bool hasExplicitWidth = false;
  bool horizontal = false;
  bool inverted = false;
  bool paging = false;
  bool refreshing = false;
  bool scrollWired = false;
  bool refreshWired = false;
  int columns = 1;
  float colBasis = -1;
  guint pagingTimer = 0;
  std::vector<int> listChildren;
  // Región viva semántica (ADR-0108 `live`): 0=off 1=polite 2=assertive
  // — updateText anuncia por gtk_accessible_announce.
  int liveLevel = 0;
  // a11y (ADR-0108): accessible=false saca al nodo del árbol AT vía
  // accessible-role NONE (STATE_HIDDEN es solo un flag, no excluye).
  // roleDecl = último `role` prop declarado (-1 = ninguno); savedRole
  // conserva el rol natural para restaurar al salir del ocultamiento.
  bool a11yHidden = false;
  int roleDecl = -1;
  int savedRole = -1;
  // Frame (applyFrame) en que nació el nodo: una región viva NO anuncia
  // el texto fijado en su frame de montaje — paridad ARIA, donde solo
  // las mutaciones posteriores a la región ya presente se anuncian.
  int bornCycle = -1;
  // ADR-0190 — `semantics.actions` por instancia: el GtkActionMuxer del
  // widget alimenta org.a11y.atspi.Action (vtable genérica de
  // gtkatspiaction para GTK_IS_WIDGET). El grupo se inserta sin
  // prefijo → el AT ve el id declarado. a11yActionMap mapea nombre
  // GAction (saneado: [a-zA-Z0-9.-]) → id declarado del contrato.
  // a11yExpanded = "expand"|"collapse"|"" — acción derivada del estado
  // `expanded` (paridad ACTION_EXPAND/COLLAPSE de Android).
  GSimpleActionGroup *a11yGroup = nullptr;
  std::unordered_map<std::string, std::string> a11yActionMap;
  std::string a11yExpanded;
};

class Applicator : public HostRenderer {
public:
  void init(GtkWidget *rootFixed, const HostOptions &opts,
            HostCallbacks cb) override;
  void shutdown() override;

  // Aplica un frame: `v` es el JSValue parseado {frame,ops} (flush JSON).
  void applyFrame(JSContext *ctx, JSValueConst v) override;
  void setViewport(int w, int h) override;
  void setRtl(bool rtl) override;
  void setTrace(bool on) override { trace = on; }
  bool measureInWindow(int id, double &x, double &y, double &w,
                       double &h) override;

  // Público para los callbacks C de GTK (usan g_app).
  std::unordered_map<int, AppNode> nodes_;
  void emitEvent(AppNode &n, const char *event, const char *origin,
                 const std::string &dataJson, const EventBind &bind);
  bool trace = false; // --trace: rects por id en stderr (ElurTrace)
  // Multiplicador de tamaño de texto declarado (sp-semántica Android):
  // ELUR_FONT_SCALE > GSettings text-scaling-factor > 1.0.
  double fontScale_ = 1.0;
  void applyFontScale(double s);
  // Widgets con animación nav-* en vuelo: relayout no puede re-ponerles
  // la posición Yoga (rompería el slide — flash + salto). navAnimFree
  // los libera al terminar el tick; ya quedan en su posición final.
  std::unordered_set<GtkWidget *> navAnimating_;
  // Zombies ADR-0023 v2: nodo IR ya muerto (delete-node) pero el widget
  // sigue pintando su exit-anim retenido en el fixed del padre — es el
  // equivalente al ViewOverlay de Android (posición absoluta congelada
  // mientras los hermanos refluyen). exitPending=true marca el estado
  // "remove-child visto, delete-node aún no" dentro de nodes_.
  std::unordered_map<int, AppNode> exiting_;
  // Contador de applyFrame — alimenta AppNode::bornCycle.
  int applyCycle_ = 0;

  // Handler interno por nombre (__elur_span_href y cía) — no es un
  // evento attachado: el JS-side lo registra en handlers por clave.
  void callHandlerStr(const char *name, const char *value) {
    if (cb_.callHandlerStr)
      cb_.callHandlerStr(name, value);
  }
  // Re-emisión del CSS del nodo desde callbacks de tick (animaciones,
  // ADR-0023) — applyVisualCss es privada; los callbacks son funciones
  // C fuera de la clase.
  void repaint(AppNode &n) { applyVisualCss(n); }
  // Libera widget + providers + tick de un nodo ya sacado del mapa
  // (delete-node, zombies exit y shutdown).
  void destroyAppNode(AppNode &n);
  // ADR-0071 — entrega de una request remota terminada a sus waiters
  // (llamada desde el callback async de libsoup; solo aplica si el
  // nodo sigue vivo y su imgSrc sigue siendo el del request).
  void imgDeliver(const std::string &key, GdkTexture *tex, int bytes);
  // Estado del pipeline de imágenes (público: el callback async de
  // libsoup es función C fuera de la clase).
  SoupSession *soup_ = nullptr;
  GCancellable *imgCanc_ = nullptr;
  std::unordered_map<std::string, std::vector<int>> imgInFlight_;
  std::list<std::string> imgLru_; // front = más reciente
  struct ImgEnt {
    GdkTexture *tex = nullptr;
    int bytes = 0;
    std::list<std::string>::iterator lru;
  };
  std::unordered_map<std::string, ImgEnt> imgCache_;
  long imgCacheBytes_ = 0;
  long imgLiveBytes_ = 0; // bytes entregados a nodos vivos (presión)

  // ADR-0179 — atajos de ámbito ventana: un key controller en captura
  // sobre la ventana; gana el último adjuntado cuyo nodo sigue mapeado.
  // keysDown_ (keycodes físicos) filtra el autorepeat.
  struct Hotkey {
    int id;
    std::string combo;
  };
  std::vector<Hotkey> hotkeys_;
  std::unordered_set<guint> keysDown_;
  bool onHotkey(guint keyval, guint keycode, GdkModifierType state);
  void dropHotkeys(int id);

  // ADR-0181 — platform views: resolución contract-first (paridad
  // Android): 1) la factory declarada por el módulo registrado
  // (ElurPlatformViewSource), 2) escape ad-hoc por proceso con
  // registerPlatformView — mismo rol que ElurRenderer.PlatformViews.
  // La factory recibe el id del nodo y un emisor (id,event,dataJson)
  // que respeta el gate de suscriptor: sin attach-event el evento se
  // descarta (mismo contrato que pvHandlers). Devuelve el GtkWidget
  // raíz de la vista; nullptr = fallo de creación (warn, nodo ausente).
  using PvEmit = modules::PvEmit;
  using PvFactory = modules::PvFactory;
  static void registerPlatformView(const std::string &module,
                                   const std::string &view, PvFactory factory);
  // Entrega de un evento de platform-view a su handler JS attachado.
  void pvEmit(int id, const std::string &event, const std::string &dataJson);
  // Resolver contract-first compartido con el carril Skia: registry
  // de módulos primero, escape ad-hoc después (misma precedencia que
  // createPlatformView).
  static PvFactory resolvePlatformView(const std::string &module,
                                       const std::string &view);

private:
  static std::unordered_map<std::string, PvFactory> &pvFactories();
  void createPlatformView(int id, const std::string &module,
                          const std::string &view, JSContext *ctx,
                          JSValueConst props);

  bool hotkeyCtl_ = false;
  void ensureHotkeyController();
  GtkWidget *rootFixed_ = nullptr;
  HostCallbacks cb_;
  std::unordered_map<std::string, int> unknownOps_;
  std::unordered_map<std::string, int> unknownTypes_;
  std::unordered_map<std::string, int> unknownProps_;
  int vpW_ = 0, vpH_ = 0;
  bool rtl_ = false;
  bool densityReported_ = false;

  void createNode(int id, const std::string &type);
  GtkWidget *surfaceOf(int parentId);
  GtkWidget *makeWidget(const std::string &type, AppNode &n);

  void applyStyle(int id, const std::string &key, bool isNum, double num,
                  const std::string &str);
  void applyVisualCss(AppNode &n);
  void applyProp(int id, const std::string &key, JSValueConst v,
                 JSContext *ctx);
  void applySemantics(int id, JSContext *ctx, JSValueConst op);

  void attachEvent(int id, const std::string &event, const std::string &handler,
                   bool continuous, const std::string &payload);
  void detachEvent(int id, const std::string &event);
  // ADR-0190 — acciones a11y invocables vía muxer del widget.
  void ensureA11yGroup(AppNode &n);
  void addA11yAction(AppNode &n, const std::string &declId,
                     const std::string &gname);
  void applyA11yActions(AppNode &n, const std::string &csv);
  void updateText(AppNode &n, const std::string &value);

  void relayout();
  void initFontScale();
  void setOverflowClip(AppNode &n);
  void navTransition(const std::string &op, JSContext *ctx, JSValueConst jop);
  void clearDetached();
  // ADR-0023: lanza la animación declarativa del nodo (animSpec o
  // exitSpec) con tick propio; cancela una anterior (último spec gana).
  void playNodeAnim(AppNode &n, bool isExit);
  // remove-child con exitSpec difiere el detach; si el delete-node del
  // par nunca llega (detach real, no animación) el barrido post-flush
  // lo ejecuta — mismo rol que el queueMicrotask web.
  void sweepExitPending();
  // ADR-0071 — pipeline de imágenes: identidad de request src+bucket,
  // waiters dedup por nodo, cache LRU por bytes, presión live.
  void imageLoad(AppNode &n, const std::string &src);
  void imgDropWaiter(int nodeId);
  void imgApplyTex(AppNode &n, GdkTexture *tex, int bytes);
  // ADR-0204 — liquidación común (load/error/fallback) de una carga.
  void imgSettle(AppNode &n, GdkTexture *tex, int bytes);
  void imgEmit(AppNode &n, const char *event, const std::string &data);
  void warnOnce(std::unordered_map<std::string, int> &m, const char *kind,
                const std::string &what);
  GSettings *fontScaleSettings_ = nullptr;
  // Último hijo detachado de un shell (remove-child): la op nav-* del
  // mismo batch lo re-inserta como overlay para el parallax (ADR-0013).
  // Ref propia hasta que la transición lo consume o la suelta.
  struct DetachedScreen {
    GtkWidget *w = nullptr;
    double x = 0, y = 0, width = 0, height = 0;
  } detached_;
};

extern Applicator g_app;

// ARIA → GtkAccessibleRole (ADR-0117) — compartida con el árbol AT-SPI
// virtual del carril Skia (elur_skia_a11y).
bool elurAriaRole(const std::string &aria, GtkAccessibleRole &out);

// keysym GDK → nombre DOM del evento `key` — compartido con el
// controller de teclado del carril Skia (elur_skia_app).
std::string elurDomKeyName(guint kv);
// ELUR_FONT_SCALE override (≤0 = sin override) — compartido con el
// carril Skia, que resuelve el mismo origen de fontScale.
double elurEnvFontScale();
// Combo canónico `ctrl+alt+shift+meta+tecla` (src/ir/shortcut.ts,
// ADR-0179) y el filtro "dispara editando" — compartidos con el
// registro de atajos del carril Skia.
std::string elurComboOf(const std::string &key, GdkModifierType st);
bool elurFiresWhileEditing(const std::string &combo);

} // namespace elur
