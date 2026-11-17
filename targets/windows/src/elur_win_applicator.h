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
#include <quickjs.h>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <winrt/Microsoft.UI.Xaml.Controls.h>
#include <winrt/Microsoft.UI.Xaml.h>

namespace mux = winrt::Microsoft::UI::Xaml;
namespace muxc = winrt::Microsoft::UI::Xaml::Controls;

namespace elur {

struct WinNode {
  int id = 0;
  std::string type;
  // Elemento posicionado en el Canvas del padre (Border wrapper
  // uniforme: bg/corners/borde en un solo sitio, paridad css-on-widget
  // del GTK). Para button/input/switch el propio control es el `el`.
  mux::UIElement el{nullptr};
  muxc::Border border{nullptr};
  muxc::Canvas inner{nullptr};            // superficie de hijos
  muxc::TextBlock textBlock{nullptr};
  muxc::Button button{nullptr};
  muxc::TextBox input{nullptr};
  muxc::ToggleSwitch sw{nullptr};
  muxc::ScrollViewer scroll{nullptr};
  muxc::Image image{nullptr};
  std::unordered_map<std::string, EventBind> events;
  std::unordered_map<std::string, std::string> visual;
  std::string textValue;
  bool suppressSignal = false;
  bool alignSet = false;
  float fontSizePx = 0;
  winrt::event_token tokClick{};
  winrt::event_token tokText{};
  winrt::event_token tokToggle{};
  winrt::event_token tokView{};
  float layX = 0, layY = 0, layW = -1, layH = -1;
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

private:
  muxc::Canvas root_{nullptr};
  int vpW_ = 390, vpH_ = 844;
  bool rtl_ = false;
  int applyCycle_ = 0;
  bool densityReported_ = false;
  std::unordered_map<std::string, int> unknownOps_, unknownProps_,
      unknownStyles_;

  void createNode(int id, const std::string &type);
  void deleteNode(int id);
  void updateText(WinNode &n, const std::string &val);
  void updateStyle(WinNode &n, JSContext *ctx, JSValueConst style);
  void updateProp(WinNode &n, const std::string &key, JSContext *ctx,
                  JSValueConst val);
  void attachEvent(int id, const std::string &event,
                   const std::string &handler, bool continuous,
                   const std::string &payload);
  void detachEvent(int id, const std::string &event);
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
