// elur_win_applicator.h — aplicador del host Windows (ADR-0220):
// DisplayOp → controles WinUI 3 (Microsoft.UI.Xaml) + árbol Yoga
// espejo (elur_yoga.cpp compartido) + eventos → __elur_*.
//
// Modelo: Canvas por nodo contenedor — Yoga entrega left/top
// relativos al padre (mismo contrato que GtkFixed), Canvas::SetLeft/
// SetTop posiciona el wrapper Border de cada hijo. `scroll-view`
// lleva ScrollViewer + Canvas interno. `button` absorbe sus hijos
// text como label (paridad GTK/Android). Medida de hojas vía
// UIElement::Measure en el hilo UI (perfil S — no cruza hilos).
#pragma once

#include "elur_events.h"
#include "elur_host_win.h"
#include "elur_uia_host.h"
#include <quickjs.h>
#include <memory>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <vector>
#include <winrt/Microsoft.UI.Xaml.Controls.h>
#include <winrt/Microsoft.UI.Xaml.h>

namespace mux = winrt::Microsoft::UI::Xaml;
namespace muxc = winrt::Microsoft::UI::Xaml::Controls;

namespace elur {

// ADR-0147 — un tramo inline del prop `spans`: rango UTF-16 [s,e)
// sobre el texto renderizado, estilo tipográfico y href opcional.
// `kids` = spans contenidos enteros (solapamiento solo por anidación).
struct WinSpan {
  int s = 0, e = 0;
  std::string href;
  std::unordered_map<std::string, std::string> style;
  std::vector<WinSpan> kids;
};

struct WinNode {
  int id = 0;
  std::string type;
  // Elemento posicionado en el Canvas del padre: siempre el ElurHost
  // (ContentControl con AutomationPeer propio — selected/expanded/
  // valueText, ADR-0220). Dentro va el Border de chrome (bg/corners/
  // borde en un solo sitio, paridad css-on-widget del GTK) o el control
  // directo (button/input/switch/slider).
  mux::UIElement el{nullptr};
  muxc::ContentControl host{nullptr};
  std::shared_ptr<ElurA11y> a11y;
  muxc::Border border{nullptr};
  muxc::Canvas inner{nullptr};            // superficie de hijos
  muxc::TextBlock textBlock{nullptr};
  muxc::Button button{nullptr};
  muxc::TextBox input{nullptr};
  muxc::ToggleSwitch sw{nullptr};
  muxc::CheckBox check{nullptr};          // switch variant="checkbox"
  muxc::RadioButton radio{nullptr};       // switch variant="radio"
  muxc::Slider slider{nullptr};
  muxc::ScrollViewer scroll{nullptr};
  muxc::RefreshContainer refresh{nullptr}; // monta al llegar refresh/refreshing
  muxc::Image image{nullptr};
  // switch activo real: apunta a sw/check/radio según `variant`
  // (recrea el control — ToggleSwitch ≠ CheckBox ≠ RadioButton).
  mux::UIElement swEl{nullptr};
  std::string variant = "switch";
  std::string fallbackSrc;
  // ADR-0204: estado ya materializado — el attach de load/error hace
  // replay igual que imgLoaded/imgFailed en GTK.
  bool imgLoaded = false, imgFailed = false;
  bool imgLoadFallback = false, imgFailFallback = false;
  int imgW = 0, imgH = 0;
  // ADR-0147: spans del TextBlock — si hay, updateText materializa
  // Inlines (Run/Span/Hyperlink) en vez de asignar .Text plano.
  std::vector<WinSpan> spans;
  std::unordered_map<std::string, EventBind> events;
  std::unordered_map<std::string, std::string> visual;
  std::string textValue;
  int absorbedTextId = 0;
  bool suppressSignal = false;
  bool alignSet = false;
  float fontSizePx = 0;
  float inputMinH = 0;
  winrt::event_token tokClick{};
  winrt::event_token tokText{};
  winrt::event_token tokToggle{};
  winrt::event_token tokView{};
  winrt::event_token tokSlider{};
  winrt::event_token tokCheckOn{}, tokCheckOff{};
  winrt::event_token tokRadioOn{}, tokRadioOff{};
  winrt::event_token tokImgOpen{}, tokImgFail{};
  winrt::event_token tokRefresh{};
  // pan por ManipulationDelta en el elemento gestual (el recognizer
  // vive en el control más profundo — los deltas no burbujean):
  // panMoved = slop 8px cruzado (paridad GtkGestureDrag).
  bool panMoved = false;
  // Path de ratón: WinUI 3 desktop solo alimenta manipulaciones de
  // touch/pen — el drag de ratón se mide por PointerMoved (GTK idem).
  bool panMouseDown = false;
  float panSX = 0, panSY = 0;
  // pinch: solo gesto de 2+ contactos — el delta dispara con
  // cualquier manipulación, la cuenta de punteros lo distingue.
  int ptrCount = 0;
  bool pinchActive = false;
  // longPress por timer (mouse): Holding solo llega de touch/pen.
  mux::DispatcherTimer lpTimer{nullptr};
  float lpX = 0, lpY = 0;
  // lpFired: el click que cierra un longPress no es press (ADR-0179).
  bool lpFired = false;
  float layX = 0, layY = 0, layW = -1, layH = -1;
  // ADR-0150: sticky — umbral lógico desde el top + scroll ancestro
  // enganchado; stickyBaseY = top de contenido sin translation.
  bool sticky = false;
  float stickyTop = 0, stickyBaseY = 0, stickyShift = 0;
  bool stickyBaseValid = false;
  muxc::ScrollViewer stickyScroll{nullptr};
  winrt::event_token tokSticky{};
};

class WinApplicator {
public:
  void init(const muxc::Canvas &root, const HostOptions &opts,
            HostCallbacks cb);
  void applyFrame(JSContext *ctx, JSValueConst v); // {frame,ops}
  void setViewport(int w, int h);
  void setRtl(bool rtl);
  void shutdown();

  HostCallbacks cb_{};
  std::unordered_map<int, WinNode> nodes_;
  bool trace = false;
  void emitEvent(WinNode &n, const char *event, const char *origin,
                 const std::string &dataJson, const EventBind &bind);
  void emitKeyFor(int id, winrt::Windows::System::VirtualKey k);

private:
  muxc::Canvas root_{nullptr};
  int vpW_ = 390, vpH_ = 844;
  bool rtl_ = false;
  int applyCycle_ = 0;
  bool densityReported_ = false;
  std::unordered_map<std::string, int> unknownOps_, unknownProps_,
      unknownStyles_;
  // ADR-0179: atajos `shortcut` — registro {id, combo canónico} como
  // en GTK; el hook PreviewKeyDown del root se instala al primero.
  struct Hotkey { int id; std::string combo; };
  std::vector<Hotkey> hotkeys_;
  bool hotkeyHooked_ = false;
  void ensureHotkeyHook();
  void dropHotkeys(int id);
  void ensureStickyScroll(WinNode &n);
  void applySticky(int id);
  // ADR-0013/0165: nav-* — hijo detachado de un `shell` retenido como
  // overlay (el nav-* del mismo batch lo re-inserta parallax).
  mux::UIElement detachedEl_{nullptr};
  float detX_ = 0, detY_ = 0, detW_ = 0, detH_ = 0;
  void navTransition(const std::string &op, JSContext *ctx,
                     JSValueConst jop);
  void clearDetached();

  void createNode(int id, const std::string &type);
  void deleteNode(int id);
  void updateText(WinNode &n, const std::string &val);
  void updateStyle(WinNode &n, JSContext *ctx, JSValueConst style);
  void updateProp(WinNode &n, const std::string &key, JSContext *ctx,
                  JSValueConst val);
  void attachEvent(int id, const std::string &event,
                   const std::string &handler, bool continuous,
                   const std::string &payload);
  void onA11yInvoke(int id, const char *act);
  void detachEvent(int id, const std::string &event);
  void swapVariant(WinNode &n, const std::string &variant);
  void wireCheckLike(int id, WinNode &n);
  void ensureRefresh(WinNode &n);
  void applySpans(WinNode &n);
  muxc::Canvas surfaceOf(int parentId); // 0/desconocido → root_
  void applyVisual(WinNode &n);
  void relayout();
  void measureLeaf(int id, float w, int wMode, float h, int hMode,
                   float &ow, float &oh);
  void warnOnce(std::unordered_map<std::string, int> &m, const char *kind,
                const std::string &what);
};

extern WinApplicator g_winapp;

} // namespace elur
