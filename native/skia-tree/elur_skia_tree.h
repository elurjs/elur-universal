// elur_skia_tree.h — árbol de render compartido para el carril Skia
// opt-in (propuesta docs/propuestas/skia-renderer-arbol.md, ADR-0123).
//
// Modelo C++ puro: DisplayOp ya decodificada (primitivas, nada de
// JSValue ni de SO) → árbol de nodos con datos de pintura + orden de
// hijos + rects inyectados por el espejo Yoga del host. Engine-agnostic
// y platform-agnostic por contrato (AGENTS.md): sin JNI, sin headers
// de motor JS, sin GTK/UIKit/WinUI. La única dep de plataforma es el
// SkFontMgr que el glue inyecta (fontconfig en Linux, NDK en Android,
// CoreText en iOS — misma API SkFontMgr).
//
// Alcance fase 0-1 (declarado): view/text/button/text-input/image,
// switch/slider, colores/borde/radius/opacity/overflow clip, texto
// single-style con wrap por palabras, press hit-test, scroll como
// clip+offset con extent/clamp (el gesto vive en el glue — drag,
// fling físico y wheel llegan por scrollBy). Fases posteriores:
// a11y virtual, IME, spans/stateStyle/animate, shaping, GPU. Las
// claves visuales no soportadas se reportan via unknownSink del host
// (warn-once, paridad aplicadores).
#pragma once

#include <cstdint>
#include <functional>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <vector>

#include "include/core/SkCanvas.h"
#include "include/core/SkFont.h"
#include "include/core/SkFontMgr.h"
#include "include/core/SkFontStyle.h"
#include "include/core/SkImage.h"
#include "include/core/SkRRect.h"
#if ELUR_SKIA_TEXT
#include "modules/skparagraph/include/FontCollection.h"
#include "modules/skparagraph/include/Paragraph.h"
#endif

namespace elur::skia {

// Attach-event reducido a lo que el hit-test necesita (el envelope
// completo lo arma el glue — el tree guarda handler+payload).
struct SkiaBind {
  std::string handler;
  bool continuous = false;
  std::string payload; // JSON objeto — merge en data del envelope
};

struct SkiaNode {
  int id = 0;
  std::string type;
  std::string text; // update-text — UTF-8
  int parent = 0;
  std::vector<int> children; // document order = paint order
  int absorbedBy = 0;        // text absorbido como label de button
  std::string absorbedText;  // label materializado en el button

  // Estilo visual acumulado (mismo vocabulario que AppNode::visual del
  // host GTK — cadenas CSS-ish: "#rrggbb[aa]", "bold", familias…).
  std::unordered_map<std::string, std::string> visual;
  std::unordered_map<std::string, float> padVals; // padding por clave
  float padL = 0, padT = 0, padR = 0, padB = 0;
  float fontSizePx = 0;  // crudo (sin fontScale)
  float lineHeight = 0;  // multiplicador unitless ADR-0140
  std::string textAlign; // "center"|"right"|"end"|…
  std::unordered_map<std::string, double> transform; // ADR-0038 partes
  double opacity = 1;                                // estilo opacity
  bool displayNone = false;                          // display:"none"
  bool overflowClip = false; // overflow:hidden|scroll|auto

  // Props escalares aplanadas por el glue (placeholder, value,
  // numberOfLines, src…). Objetos/arrays no cruzan — el glue los
  // reporta como no-soportados en fase 0.
  std::unordered_map<std::string, std::string> props;

  std::unordered_map<std::string, SkiaBind> events;

  // Rect padre-relativo inyectado por el espejo Yoga tras layout
  // (coordenadas de Yoga = lo que GtkFixed espera — la posición
  // absoluta se acumula al pintar/hit-testear).
  float rx = 0, ry = 0, rw = 0, rh = 0;
  bool hasRect = false;

  // Offset de scroll host-side (scroll-view/scroll) — gesto por
  // scrollBy (clamp al extent), scrollTop programático y reset-node.
  float scrollX = 0, scrollY = 0;

  // Imagen decodificada inyectada por el glue (gdk-pixbuf en Linux,
  // BitmapFactory en Android — el árbol no decodifica).
  sk_sp<SkImage> image;
};

class SkiaTree {
public:
  std::unordered_map<int, SkiaNode> nodes;
  std::vector<int> roots; // ids cuyo parent no existe (raíz del DL)

  // Id del nodo con foco virtual (fase 2) — el painter dibuja el
  // anillo de foco alrededor de su rect. Lo mantiene el glue.
  int focusedId = 0;

  // FontMgr de plataforma (inyectado por el glue — fontconfig en
  // Linux). Sin él el texto no mide ni pinta (warn vía sink del host).
  void setFontMgr(sk_sp<SkFontMgr> fm);
  // Multiplicador de tamaño de texto (sp, paridad ELUR_FONT_SCALE).
  void setFontScale(double s) { fontScale_ = s; }
  void setRtl(bool rtl) { rtl_ = rtl; }
  bool rtl() const { return rtl_; }

  // Espejo de DisplayOps ya decodificadas.
  void createNode(int id, const std::string &type);
  void updateText(int id, const std::string &value);
  // Registra clave visual/padding/transform; devuelve false si la
  // clave no es visual (el glue la cuenta como no-soportada si el
  // espejo Yoga tampoco la tomó).
  bool setStyle(int id, const std::string &key, bool isNum, double num,
                const std::string &str);
  void setProp(int id, const std::string &key, const std::string &flat);
  void insertChild(int parentId, int childId, int index);
  void removeChild(int parentId, int childId);
  void moveChild(int parentId, int childId, int index);
  void deleteNode(int id);
  void attachEvent(int id, const std::string &event, const std::string &handler,
                   bool continuous, const std::string &payload);
  void detachEvent(int id, const std::string &event);
  void resetNode(int id);

  // Rect del sink Yoga (padre-relativo).
  void setRect(int id, float x, float y, float w, float h);

  // Intrínsecos de switch/slider medidos por el glue del host real
  // (gtk_widget_measure en Linux) — no constantes adivinadas.
  void setIntrinsics(float switchW, float switchH, float sliderW,
                     float sliderH) {
    swW_ = switchW;
    swH_ = switchH;
    slW_ = sliderW;
    slH_ = sliderH;
  }

  // Hojas con medida propia (text/button/text-input): misma
  // semántica que el hook del espejo — wMode/hMode: 0 undefined,
  // 1 exactly, 2 atMost; la salida incluye padding host-side.
  void measure(int id, float w, int wMode, float h, int hMode, float &ow,
               float &oh);
  bool isMeasuredLeaf(int id) const;
  // Offset del baseline desde el top (paridad baselineOf del host).
  float baseline(int id, float w, float h);

  // Paint DFS desde roots acumulando offsets padre→absoluto.
  void paint(SkCanvas &canvas);

  // Hit-test top-down (z-order inverso) sobre el último layout:
  // devuelve el nodo más profundo con `event` attachado bajo (x,y)
  // absolutas, o 0. El glue emite el evento con su envelope.
  int hitTest(float x, float y, const std::string &event);
  // Nodo más profundo bajo (x,y) con rect (sin filtro de evento) —
  // para controles y posición absoluta del puntero.
  int nodeAt(float x, float y);
  // Punto (absoluto) → coordenada local del nodo (desandando scroll
  // y offsets de ancestros).
  bool pointInNode(int id, float x, float y, float &lx, float &ly) const;

  // Scroll host-side (scroll/scroll-view):
  // scrollableAt = el scroll más profundo que contiene (x,y), 0 si
  // ninguno — resuelve la rivalidad con pan/press de hijos en el glue.
  int scrollableAt(float x, float y);
  // Extent de contenido (mayor fondo de descendientes en el espacio
  // del scroll) → límites de clamp.
  float maxScrollY(int id) const;
  float maxScrollX(int id) const;
  // Programático (prop scrollTop/scrollLeft) — clamps, sin evento.
  void setScroll(int id, float x, float y);
  // Gesto: desplaza y devuelve true si el offset cambió (topa el
  // límite → false; el glue lo usa para no emitir scroll espurio).
  bool scrollBy(int id, float dx, float dy);
  // Absolute content-space offsets for children paint (interno).
  float scrollOffsetX(const SkiaNode &n) const { return n.scrollX; }
  // Posición absoluta del nodo (cadena de rects − scroll ancestros) —
  // bounds a11y, rect del cursor IME.
  bool absPos(int id, float &ax, float &ay) const;

  // Imagen — el glue decodifica y la inyecta ya raster.
  void setImage(int id, sk_sp<SkImage> img);

  // Controles (props flat por setProp — checked/progress/min/max):
  // toggle del switch; sliderSetAt devuelve el progress calculado
  // desde x local del nodo (clamp [min,max]).
  bool switchToggle(int id);
  float sliderSetAt(int id, float localX);

private:
  sk_sp<SkFontMgr> fontMgr_;
#if ELUR_SKIA_TEXT
  sk_sp<::skia::textlayout::FontCollection> fontCol_; // perezosa de fontMgr_
#endif
  double fontScale_ = 1.0;
  bool rtl_ = false;
  // Intrínsecos inyectados por el glue (0 = sin medir — fallback
  // razonable en measure()).
  float swW_ = 52, swH_ = 28, slW_ = 200, slH_ = 24;

  void paintNode(SkCanvas &c, SkiaNode &n, float absX, float absY,
                 double parentAlpha);
  void paintBox(SkCanvas &c, SkiaNode &n, float x, float y, double alpha);
  void paintTextBlock(SkCanvas &c, SkiaNode &n, const std::string &txt, float x,
                      float y, float w, float h, double alpha);
  SkFont fontFor(const SkiaNode &n) const;
#if ELUR_SKIA_TEXT
  // SkParagraph (fase 3): shaping+wrap+bidi reales — el layoutW es el
  // ancho interno ya restado de padding; ≤0 = sin wrap. La font
  // collection se construye perezosa del fontMgr inyectado. Sin la
  // lib (ELUR_SKIA_TEXT ausente) el path es fontFor+wrapLines.
  std::unique_ptr<::skia::textlayout::Paragraph>
  paragraphFor(const SkiaNode &n, const std::string &txt, float layoutW,
               double alpha = 1.0);
#endif
  // Wrap por palabras a maxW (PANGO_WRAP_WORD_CHAR) — devuelve las
  // líneas ya cortadas a numberOfLines si la prop existe.
  std::vector<std::string> wrapLines(const SkiaNode &n, const std::string &txt,
                                     float maxW);
  float lineHeightPx(const SkiaNode &n, const SkFont &f) const;
  void paintControl(SkCanvas &c, SkiaNode &n, float x, float y, double alpha);
  void paintImage(SkCanvas &c, SkiaNode &n, float x, float y, double alpha);
  float contentExtent(int id, bool vertical) const;
  void extentWalk(const SkiaNode &n, float ox, float oy, bool vertical,
                  float &ext) const;
};

} // namespace elur::skia
