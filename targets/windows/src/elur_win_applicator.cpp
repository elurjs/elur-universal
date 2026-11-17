// elur_win_applicator.cpp — ver header. M1: tipos box/column/row/
// text/button/text-input/switch/scroll-view/image/stack (fallback a
// contenedor); eventos press/input/change/submit/scroll; estilos
// visuales bg/color/fontSize/fontWeight/borderRadius/borders/opacity/
// textAlign/padding-visual; resto → warnOnce honesto.

#include "elur_win_applicator.h"

#include "elur_js.h"
#include "elur_modules.h"
#include "elur_yoga.h"

#include <algorithm>
#include <cstdio>
#include <winrt/Microsoft.UI.Text.h>
#include <winrt/Microsoft.UI.Xaml.Controls.Primitives.h>
#include <winrt/Microsoft.UI.Xaml.Input.h>
#include <winrt/Microsoft.UI.Xaml.Media.Imaging.h>
#include <winrt/Microsoft.UI.Xaml.Media.h>
#include <winrt/Windows.Foundation.Collections.h>
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.UI.h>
#include <winrt/base.h>

namespace wf = winrt::Windows::Foundation;
namespace wu = winrt::Windows::UI;
namespace wut = winrt::Microsoft::UI::Text;
namespace muxm = winrt::Microsoft::UI::Xaml::Media;
namespace muxi = winrt::Microsoft::UI::Xaml::Input;
using winrt::Microsoft::UI::Xaml::Thickness;
using winrt::Windows::Foundation::Size;

void dlog(const char *fmt, ...);

namespace elur {

WinApplicator g_winapp;

namespace {

// "#rrggbb" | "#aarrggbb" | "rgb(r,g,b)" → Color. "" → transparent.
wu::Color parseColor(const std::string &s, bool &ok) {
  ok = false;
  auto hex = [](char c) -> int {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    if (c >= 'A' && c <= 'F') return c - 'A' + 10;
    return -1;
  };
  if (s.size() == 7 && s[0] == '#') {
    wu::Color c{255, 0, 0, 0};
    int v[3];
    for (int i = 0; i < 3; i++) {
      int h1 = hex(s[1 + i * 2]), h2 = hex(s[2 + i * 2]);
      if (h1 < 0 || h2 < 0) return {};
      v[i] = h1 * 16 + h2;
    }
    c.R = (uint8_t)v[0]; c.G = (uint8_t)v[1]; c.B = (uint8_t)v[2];
    ok = true;
    return c;
  }
  if (s.size() == 9 && s[0] == '#') {
    wu::Color c;
    int v[4];
    for (int i = 0; i < 4; i++) {
      int h1 = hex(s[1 + i * 2]), h2 = hex(s[2 + i * 2]);
      if (h1 < 0 || h2 < 0) return {};
      v[i] = h1 * 16 + h2;
    }
    c.A = (uint8_t)v[0]; c.R = (uint8_t)v[1]; c.G = (uint8_t)v[2];
    c.B = (uint8_t)v[3];
    ok = true;
    return c;
  }
  if (s.rfind("rgb(", 0) == 0 && s.size() > 5) {
    int r = 0, g = 0, b = 0;
    if (sscanf_s(s.c_str() + 4, "%d,%d,%d", &r, &g, &b) == 3) {
      ok = true;
      return wu::Color{255, (uint8_t)r, (uint8_t)g, (uint8_t)b};
    }
  }
  return {};
}

muxm::Brush brushOf(const std::string &s) {
  bool ok = false;
  wu::Color c = parseColor(s, ok);
  if (!ok)
    return nullptr;
  return muxm::SolidColorBrush(c);
}

winrt::hstring hs(const std::string &s) {
  int n = MultiByteToWideChar(CP_UTF8, 0, s.c_str(), (int)s.size(),
                              nullptr, 0);
  std::wstring w((size_t)n, L'\0');
  MultiByteToWideChar(CP_UTF8, 0, s.c_str(), (int)s.size(), w.data(), n);
  return winrt::hstring(w);
}

// Sufijos "px" tolerados (el wire emite números o "12px").
double pxOf(const std::string &s, double dflt = 0) {
  if (s.empty())
    return dflt;
  return atof(s.c_str());
}

// Xaml no permite reparenting directo (E_INVALIDARG si el elemento ya
// tiene padre visual; GTK lo toleraba). Hay que quitarlo primero.
void detachVisual(mux::UIElement const &el) {
  if (!el)
    return;
  auto fe = el.try_as<mux::FrameworkElement>();
  if (!fe)
    return;
  auto parent = fe.Parent();
  if (!parent)
    return;
  if (auto panel = parent.try_as<muxc::Panel>()) {
    auto children = panel.Children();
    uint32_t idx = 0;
    if (children.IndexOf(el, idx))
      children.RemoveAt(idx);
  } else if (auto border = parent.try_as<muxc::Border>()) {
    if (border.Child() == el)
      border.Child(nullptr);
  } else if (auto sv = parent.try_as<muxc::ScrollViewer>()) {
    if (sv.Content() == el)
      sv.Content(nullptr);
  } else if (auto cc = parent.try_as<muxc::ContentControl>()) {
    if (cc.Content() == el)
      cc.Content(nullptr);
  }
}

} // namespace

void WinApplicator::warnOnce(std::unordered_map<std::string, int> &m,
                             const char *kind, const std::string &what) {
  if (++m[what] == 1)
    fprintf(stderr, "[elur-windows] %s sin soporte aún: %s\n", kind,
            what.c_str());
}

// ── Fábrica por tipo IR ────────────────────────────────────────────

void WinApplicator::createNode(int id, const std::string &type) {
  WinNode n;
  n.id = id;
  n.type = type;

  auto withBorder = [&](mux::UIElement content) {
    n.border = muxc::Border();
    if (content)
      n.border.Child(content);
    n.el = n.border;
  };

  if (type == "text") {
    n.textBlock = muxc::TextBlock();
    n.textBlock.TextWrapping(mux::TextWrapping::Wrap);
    withBorder(n.textBlock);
  } else if (type == "button") {
    n.button = muxc::Button();
    n.el = n.button;
  } else if (type == "text-input") {
    n.input = muxc::TextBox();
    n.el = n.input;
  } else if (type == "switch") {
    n.sw = muxc::ToggleSwitch();
    n.sw.OnContent(nullptr);
    n.sw.OffContent(nullptr);
    n.el = n.sw;
  } else if (type == "scroll-view" || type == "scroll") {
    n.inner = muxc::Canvas();
    n.scroll = muxc::ScrollViewer();
    n.scroll.Content(n.inner);
    n.scroll.VerticalScrollBarVisibility(
        muxc::ScrollBarVisibility::Auto);
    n.scroll.HorizontalScrollBarVisibility(
        muxc::ScrollBarVisibility::Disabled);
    withBorder(n.scroll);
  } else if (type == "image") {
    n.image = muxc::Image();
    n.image.Stretch(muxm::Stretch::UniformToFill);
    withBorder(n.image);
  } else {
    // box/column/row/stack/view/<desconocido> — contenedor con inner.
    n.inner = muxc::Canvas();
    withBorder(n.inner);
    if (type != "box" && type != "column" && type != "row" &&
        type != "stack" && type != "view")
      warnOnce(unknownOps_, "type", type);
  }
  nodes_[id] = n;
  yoga::nodeCreate(id, type);
}

// Superficie de hijos para parentId — mismo contrato que surfaceOf()
// en el aplicador GTK: 0 o padre desconocido → Canvas raíz; padre con
// `inner` → su Canvas interno; padre hoja → null (el caller advierte).
muxc::Canvas WinApplicator::surfaceOf(int parentId) {
  auto it = nodes_.find(parentId);
  if (it == nodes_.end())
    return root_;
  return it->second.inner;
}

void WinApplicator::deleteNode(int id) {
  auto it = nodes_.find(id);
  if (it == nodes_.end())
    return;
  WinNode &n = it->second;
  if (n.button && n.tokClick.value)
    n.button.Click(n.tokClick);
  if (n.input && n.tokText.value)
    n.input.TextChanged(n.tokText);
  if (n.sw && n.tokToggle.value)
    n.sw.Toggled(n.tokToggle);
  if (n.scroll && n.tokView.value)
    n.scroll.ViewChanged(n.tokView);
  detachVisual(n.el);
  nodes_.erase(it);
  yoga::nodeDelete(id);
}

// ── Texto / props / estilos ────────────────────────────────────────

void WinApplicator::updateText(WinNode &n, const std::string &val) {
  n.textValue = val;
  if (n.textBlock)
    n.textBlock.Text(hs(val));
  else if (n.button)
    n.button.Content(winrt::box_value(hs(val)));
  else if (n.input) {
    n.suppressSignal = true;
    n.input.Text(hs(val));
    n.suppressSignal = false;
  } else if (n.sw) {
    n.suppressSignal = true;
    n.sw.IsOn(val == "true" || val == "1");
    n.suppressSignal = false;
  } else
    warnOnce(unknownOps_, "update-text", n.type);
  yoga::nodeSetText(n.id);
}

void WinApplicator::updateProp(WinNode &n, const std::string &key,
                               JSContext *ctx, JSValueConst val) {
  if (key == "value" && n.input) {
    n.suppressSignal = true;
    n.input.Text(hs(jsStr(ctx, val)));
    n.suppressSignal = false;
    return;
  }
  if (key == "placeholder" && n.input) {
    n.input.PlaceholderText(hs(jsStr(ctx, val)));
    return;
  }
  if (key == "src" && n.image) {
    std::string src = jsStr(ctx, val);
    try {
      muxm::Imaging::BitmapImage bi;
      bi.UriSource(wf::Uri(hs(src)));
      n.image.Source(bi);
    } catch (...) {
      emitEvent(n, "error", "program",
                "{\"message\":\"image load failed\"}",
                n.events.count("error") ? n.events["error"]
                                        : EventBind{});
    }
    return;
  }
  if (key == "editable" && n.input) {
    n.input.IsReadOnly(!JS_ToBool(ctx, val));
    return;
  }
  if (key == "readOnly" && n.input) {
    n.input.IsReadOnly(JS_ToBool(ctx, val));
    return;
  }
  if (key == "checked" && n.sw) {
    n.suppressSignal = true;
    n.sw.IsOn(JS_ToBool(ctx, val));
    n.suppressSignal = false;
    return;
  }
  if (key == "dir") {
    yoga::nodeSetDir(n.id, jsStr(ctx, val) == "rtl");
    return;
  }
  if (key == "visible") {
    if (n.el)
      n.el.Visibility(JS_ToBool(ctx, val) ? mux::Visibility::Visible
                                          : mux::Visibility::Collapsed);
    return;
  }
  warnOnce(unknownProps_, "prop", key + "@" + n.type);
}

// update-style: isNum decide el carril f64/str (ADR-0050). Los estilos
// de layout van al mirror Yoga; los visuales al wrapper/control.
void WinApplicator::updateStyle(WinNode &n, JSContext *ctx,
                                JSValueConst style) {
  JSPropertyEnum *tab = nullptr;
  uint32_t len = 0;
  if (JS_GetOwnPropertyNames(ctx, &tab, &len, style,
                             JS_GPN_STRING_MASK | JS_GPN_ENUM_ONLY) < 0)
    return;
  for (uint32_t i = 0; i < len; i++) {
    JSAtom atom = tab[i].atom;
    JSValue keyv = JS_AtomToString(ctx, atom);
    std::string key = jsStr(ctx, keyv);
    JS_FreeValue(ctx, keyv);
    JSValue val = JS_GetProperty(ctx, style, atom);
    if (JS_IsNumber(val)) {
      double num = 0;
      JS_ToFloat64(ctx, &num, val);
      yoga::nodeSetStyle(n.id, key, true, num, "");
      n.visual.erase(key);
    } else {
      std::string s = jsStr(ctx, val);
      yoga::nodeSetStyle(n.id, key, false, 0, s);
      n.visual[key] = s;
    }
    JS_FreeValue(ctx, val);
    JS_FreeAtom(ctx, atom);
  }
  js_free(ctx, tab);
  applyVisual(n);
}

void WinApplicator::applyVisual(WinNode &n) {
  auto find = [&](const char *k) -> const std::string * {
    auto i = n.visual.find(k);
    return i == n.visual.end() ? nullptr : &i->second;
  };
  mux::UIElement target = n.el;
  if (const std::string *bg = find("backgroundColor")) {
    if (auto b = brushOf(*bg)) {
      if (n.border)
        n.border.Background(b);
      else if (n.button)
        n.button.Background(b);
      else if (n.input)
        n.input.Background(b);
      else if (n.sw)
        n.sw.Background(b);
    }
  }
  if (const std::string *fg = find("color")) {
    if (auto b = brushOf(*fg)) {
      if (n.textBlock)
        n.textBlock.Foreground(b);
      else if (n.button)
        n.button.Foreground(b);
      else if (n.input)
        n.input.Foreground(b);
    }
  }
  if (const std::string *fs = find("fontSize")) {
    double px = pxOf(*fs);
    if (px > 0) {
      n.fontSizePx = (float)px;
      if (n.textBlock)
        n.textBlock.FontSize(px);
      else if (n.button)
        n.button.FontSize(px);
      else if (n.input)
        n.input.FontSize(px);
    }
  }
  if (const std::string *fw = find("fontWeight")) {
    auto w = wut::FontWeights::Normal();
    if (*fw == "bold" || pxOf(*fw) >= 600)
      w = wut::FontWeights::Bold();
    if (n.textBlock)
      n.textBlock.FontWeight(w);
    else if (n.button)
      n.button.FontWeight(w);
  }
  if (const std::string *ta = find("textAlign")) {
    n.alignSet = true;
    mux::TextAlignment a = mux::TextAlignment::Left;
    if (*ta == "center")
      a = mux::TextAlignment::Center;
    else if (*ta == "right" || *ta == "end")
      a = mux::TextAlignment::Right;
    else if (*ta == "justify")
      a = mux::TextAlignment::Justify;
    if (n.textBlock)
      n.textBlock.TextAlignment(a);
    else if (n.input)
      n.input.TextAlignment(a);
  }
  if (n.border) {
    const std::string *br = find("borderRadius");
    if (br) {
      double r = pxOf(*br);
      n.border.CornerRadius(mux::CornerRadius{r, r, r, r});
    }
    const std::string *bc = find("borderColor");
    const std::string *bw = find("borderWidth");
    if (bc || bw) {
      if (bc)
        if (auto b = brushOf(*bc))
          n.border.BorderBrush(b);
      double t = bw ? pxOf(*bw, 1) : 1;
      n.border.BorderThickness(Thickness{t, t, t, t});
    }
    // Padding visual: Yoga lo lleva en el árbol para contenedores;
    // en hojas con measureFunc lo suma la medida (padVals), como en
    // GTK — aquí no lo duplicamos.
  }
  if (const std::string *op = find("opacity")) {
    if (n.el)
      n.el.Opacity(pxOf(*op, 1));
  }
  if (const std::string *ov = find("overflow")) {
    // M1: ScrollViewer ya gestiona scroll; hidden → clip al rect
    // (XAML recorta hijos por defecto en Canvas si el border tiene
    // tamaño fijado por el rect Yoga — nada que hacer de momento).
    if (*ov != "hidden" && *ov != "scroll" && *ov != "auto" &&
        *ov != "visible")
      warnOnce(unknownStyles_, "style", "overflow:" + *ov);
  }
}

// ── Medida de hojas (hook síncrono de yoga) ────────────────────────

void WinApplicator::measureLeaf(int id, float w, int wMode, float h,
                                int hMode, float &ow, float &oh) {
  auto it = nodes_.find(id);
  if (it == nodes_.end()) {
    ow = oh = 0;
    return;
  }
  WinNode &n = it->second;
  auto availW = (wMode == YGMeasureModeUndefined || w <= 0)
                    ? std::numeric_limits<float>::infinity()
                    : w;
  auto availH = (hMode == YGMeasureModeUndefined || h <= 0)
                    ? std::numeric_limits<float>::infinity()
                    : h;
  mux::UIElement probe{nullptr};
  if (n.textBlock)
    probe = n.textBlock;
  else if (n.button)
    probe = n.button;
  else if (n.input)
    probe = n.input;
  else if (n.sw)
    probe = n.sw;
  if (!probe) {
    ow = wMode == YGMeasureModeUndefined ? 0 : w;
    oh = hMode == YGMeasureModeUndefined ? 0 : h;
    return;
  }
  probe.Measure(Size{availW, availH});
  Size d = probe.DesiredSize();
  // Controles templated (Button/ToggleSwitch/TextBox) devuelven 0×0
  // si se miden antes de entrar al visual tree: el template solo se
  // instancia en load. Sin fallback Yoga les da rect 0 y el control
  // queda invisible aunque funcione — intrínsecos del default style.
  if (d.Width <= 0 || d.Height <= 0) {
    if (n.sw)
      d = Size{60, 24};
    else if (n.input)
      d = Size{120, 32};
    else if (n.button)
      d = Size{88, 32};
  }
  ow = wMode == YGMeasureModeExactly ? w : std::min(d.Width, availW);
  oh = hMode == YGMeasureModeExactly ? h : std::min(d.Height, availH);
  float pl = 0, pt = 0, pr = 0, pb = 0;
  yoga::padOf(id, pl, pt, pr, pb);
  ow += pl + pr;
  oh += pt + pb;
}

// ── Eventos (attach-event → control nativo) ────────────────────────

void WinApplicator::attachEvent(int id, const std::string &event,
                                const std::string &handler,
                                bool continuous,
                                const std::string &payload) {
  auto it = nodes_.find(id);
  if (it == nodes_.end())
    return;
  WinNode &n = it->second;
  n.events[event] = EventBind{handler, continuous, payload};

  if (event == "press") {
    if (n.button) {
      if (!n.tokClick.value)
        n.tokClick = n.button.Click([this, id](auto const &, auto const &) {
          auto i = nodes_.find(id);
          if (i != nodes_.end() && i->second.events.count("press"))
            emitEvent(i->second, "press", "user", "{}",
                      i->second.events["press"]);
        });
    } else if (n.el) {
      n.el.Tapped([this, id](auto const &,
                             muxi::TappedRoutedEventArgs const &) {
        auto i = nodes_.find(id);
        if (i != nodes_.end() && i->second.events.count("press"))
          emitEvent(i->second, "press", "user", "{}",
                    i->second.events["press"]);
      });
    }
    return;
  }
  if (event == "input" || event == "change") {
    if (n.input) {
      if (!n.tokText.value)
        n.tokText =
            n.input.TextChanged([this, id](auto const &, auto const &) {
              auto i = nodes_.find(id);
              if (i == nodes_.end() || i->second.suppressSignal)
                return;
              WinNode &nn = i->second;
              std::string t = winrt::to_string(nn.input.Text());
              const char *ev = nn.events.count("input") ? "input"
                                                        : "change";
              auto eb = nn.events.find(ev);
              if (eb != nn.events.end())
                emitEvent(nn, ev, "user",
                          std::string("{\"value\":") +
                              modules::jsonQuote(t) + "}",
                          eb->second);
            });
    } else if (n.sw) {
      if (!n.tokToggle.value)
        n.tokToggle = n.sw.Toggled([this, id](auto const &, auto const &) {
          auto i = nodes_.find(id);
          if (i == nodes_.end() || i->second.suppressSignal)
            return;
          WinNode &nn = i->second;
          const char *ev = nn.events.count("change") ? "change" : "input";
          auto eb = nn.events.find(ev);
          if (eb != nn.events.end())
            emitEvent(nn, ev, "user",
                      std::string("{\"value\":") +
                          (nn.sw.IsOn() ? "true" : "false") + "}",
                      eb->second);
        });
    } else
      warnOnce(unknownProps_, "event-pendiente",
               event + "@" + n.type);
    return;
  }
  if (event == "submit" && n.input) {
    n.input.KeyDown([this, id](auto const &,
                               muxi::KeyRoutedEventArgs const &e) {
      if (e.Key() != winrt::Windows::System::VirtualKey::Enter)
        return;
      auto i = nodes_.find(id);
      if (i == nodes_.end())
        return;
      auto eb = i->second.events.find("submit");
      if (eb != i->second.events.end())
        emitEvent(i->second, "submit", "user",
                  std::string("{\"value\":") +
                      modules::jsonQuote(
                          winrt::to_string(i->second.input.Text())) +
                      "}",
                  eb->second);
    });
    return;
  }
  if (event == "scroll" && n.scroll) {
    auto emitMetrics = [this](WinNode &nd) {
      auto eb = nd.events.find("scroll");
      if (eb == nd.events.end())
        return;
      // {y,x,vh,vw,ch,cw,node} — mismo contrato que emitScrollMetrics
      // GTK: endReached lo sintetiza el reconciler sobre estos campos.
      char buf[256];
      snprintf(buf, sizeof(buf),
               "{\"y\":%.1f,\"x\":%.1f,\"vh\":%.1f,\"vw\":%.1f,"
               "\"ch\":%.1f,\"cw\":%.1f,\"node\":%d}",
               nd.scroll.VerticalOffset(), nd.scroll.HorizontalOffset(),
               nd.scroll.ViewportHeight(), nd.scroll.ViewportWidth(),
               nd.scroll.ExtentHeight(), nd.scroll.ExtentWidth(),
               nd.id);
      emitEvent(nd, "scroll", "user", buf, eb->second);
    };
    if (!n.tokView.value)
      n.tokView = n.scroll.ViewChanged(
          [this, id, emitMetrics](auto const &, auto const &) {
            auto i = nodes_.find(id);
            if (i == nodes_.end() || i->second.suppressSignal)
              return;
            emitMetrics(i->second);
          });
    emitMetrics(n); // métricas iniciales — igual que en el attach GTK
    return;
  }
  warnOnce(unknownProps_, "event-pendiente", event + "@" + n.type);
}

void WinApplicator::detachEvent(int id, const std::string &event) {
  auto it = nodes_.find(id);
  if (it != nodes_.end())
    it->second.events.erase(event);
}

void WinApplicator::emitEvent(WinNode &n, const char *event,
                              const char *origin,
                              const std::string &dataJson,
                              const EventBind &bind) {
  (void)n;
  dlog("[elur] emit %s handler=%s\n", event, bind.handler.c_str());
  emitHostEvent(cb_, bind, event, origin, dataJson);
}

// ── Layout ─────────────────────────────────────────────────────────

void WinApplicator::relayout() {
  int n = yoga::layoutIfDirty([this](int id, float x, float y, float w,
                                     float h) {
    auto it = nodes_.find(id);
    if (it == nodes_.end() || !it->second.el)
      return;
    WinNode &nd = it->second;
    nd.layX = x; nd.layY = y; nd.layW = w; nd.layH = h;
    muxc::Canvas::SetLeft(nd.el, x);
    muxc::Canvas::SetTop(nd.el, y);
    if (auto fe = nd.el.try_as<mux::FrameworkElement>()) {
      if (w >= 0)
        fe.Width(w);
      if (h >= 0)
        fe.Height(h);
    }
    // El inner canvas del scroll necesita su propio tamaño de
    // contenido: ScrollViewer desplaza, el canvas recibe los rects
    // de los hijos igual que el GtkFixed interno.
  });
  // Canvas no reporta DesiredSize: sin extent el ScrollViewer no
  // scrollea. Se fija al bbox de los hijos (equivalente al natural
  // size que GtkFixed da al GtkScrolledWindow en Linux).
  for (auto &kv : nodes_) {
    WinNode &nd = kv.second;
    if (!nd.scroll || !nd.inner)
      continue;
    float cw = 0, ch = 0;
    for (auto const &child : nd.inner.Children()) {
      auto fe = child.try_as<mux::FrameworkElement>();
      if (!fe)
        continue;
      float x = (float)muxc::Canvas::GetLeft(child) + (float)fe.Width();
      float y = (float)muxc::Canvas::GetTop(child) + (float)fe.Height();
      if (x > cw)
        cw = x;
      if (y > ch)
        ch = y;
    }
    if (cw > 0)
      nd.inner.Width(cw);
    if (ch > 0)
      nd.inner.Height(ch);
  }
  if (trace && n > 0)
    yoga::dumpRects(stderr);
}

// ── Ops ────────────────────────────────────────────────────────────

void WinApplicator::applyFrame(JSContext *ctx, JSValueConst v) {
  applyCycle_++;
  JSValue ops = jsGet(ctx, v, "ops");
  if (!JS_IsArray(ops)) {
    JS_FreeValue(ctx, ops);
    return;
  }
  int64_t len = 0;
  JS_GetLength(ctx, ops, &len);

  for (int64_t i = 0; i < len; i++) {
    JSValue op = JS_GetPropertyInt64(ctx, ops, i);
    std::string name = jsGetStr(ctx, op, "op");
    int id = jsInt(ctx, op, "id");
    if (GetEnvironmentVariableA("ELUR_DEBUG", nullptr, 0) > 1)
      fprintf(stderr, "[op] %s id=%d\n", name.c_str(), id);

    try {
    if (name == "create-node") {
      createNode(id, jsGetStr(ctx, op, "type"));
    } else if (name == "update-text") {
      auto it = nodes_.find(id);
      if (it != nodes_.end())
        updateText(it->second, jsGetStr(ctx, op, "value"));
    } else if (name == "update-style") {
      auto it = nodes_.find(id);
      if (it != nodes_.end()) {
        JSValue st = jsGet(ctx, op, "style");
        updateStyle(it->second, ctx, st);
        JS_FreeValue(ctx, st);
      }
    } else if (name == "update-props" ||
               name == "update-platform-view-props") {
      auto it = nodes_.find(id);
      if (it != nodes_.end()) {
        JSValue pr = jsGet(ctx, op, "changedProps");
        JSPropertyEnum *tab = nullptr;
        uint32_t plen = 0;
        if (JS_GetOwnPropertyNames(ctx, &tab, &plen, pr,
                                   JS_GPN_STRING_MASK |
                                       JS_GPN_ENUM_ONLY) == 0) {
          for (uint32_t k = 0; k < plen; k++) {
            JSAtom atom = tab[k].atom;
            JSValue keyv = JS_AtomToString(ctx, atom);
            std::string key = jsStr(ctx, keyv);
            JS_FreeValue(ctx, keyv);
            JSValue val = JS_GetProperty(ctx, pr, atom);
            updateProp(it->second, key, ctx, val);
            JS_FreeValue(ctx, val);
            JS_FreeAtom(ctx, atom);
          }
          js_free(ctx, tab);
        }
        JS_FreeValue(ctx, pr);
      }
    } else if (name == "insert-child") {
      int parentId = jsInt(ctx, op, "parentId");
      int childId = jsInt(ctx, op, "childId");
      int index = jsInt(ctx, op, "index");
      auto pi = nodes_.find(parentId);
      auto ci = nodes_.find(childId);
      if (ci != nodes_.end() && ci->second.el) {
        muxc::Canvas target = surfaceOf(parentId);
        detachVisual(ci->second.el);
        // Button absorbe hijos text como label (paridad GTK).
        if (pi != nodes_.end() && pi->second.button &&
            ci->second.textBlock) {
          pi->second.button.Content(ci->second.el);
          yoga::absorbIntoButton(childId, parentId);
        } else if (target) {
          auto count = target.Children().Size();
          uint32_t idx =
              index < 0 ? count
                        : std::min<uint32_t>((uint32_t)index, count);
          target.Children().InsertAt(idx, ci->second.el);
        } else {
          warnOnce(unknownOps_, "insert", name);
        }
        yoga::nodeInsert(parentId, childId, index);
      }
    } else if (name == "remove-child") {
      int parentId = jsInt(ctx, op, "parentId");
      int childId = jsInt(ctx, op, "childId");
      auto ci = nodes_.find(childId);
      if (ci != nodes_.end() && ci->second.el) {
        detachVisual(ci->second.el);
        yoga::nodeRemove(parentId, childId);
      }
    } else if (name == "move-child") {
      yoga::nodeMove(jsInt(ctx, op, "parentId"),
                     jsInt(ctx, op, "childId"), jsInt(ctx, op, "index"));
      // Reorden visual en el Canvas: quitar y reinsertar en index.
      int parentId = jsInt(ctx, op, "parentId");
      int childId = jsInt(ctx, op, "childId");
      auto ci = nodes_.find(childId);
      if (ci != nodes_.end() && ci->second.el) {
        muxc::Canvas target = surfaceOf(parentId);
        if (target) {
          auto children = target.Children();
          detachVisual(ci->second.el);
          int index = jsInt(ctx, op, "index");
          uint32_t idx = index < 0
                             ? children.Size()
                             : std::min<uint32_t>((uint32_t)index,
                                                  children.Size());
          children.InsertAt(idx, ci->second.el);
        }
      }
    } else if (name == "delete-node") {
      deleteNode(id);
    } else if (name == "attach-event") {
      attachEvent(id, jsGetStr(ctx, op, "event"),
                  jsGetStr(ctx, op, "handler"),
                  jsGetStr(ctx, op, "class") == "continuous",
                  jsGetStr(ctx, op, "payload"));
    } else if (name == "detach-event") {
      detachEvent(id, jsGetStr(ctx, op, "event"));
    } else if (name == "reset-node") {
      auto it = nodes_.find(id);
      if (it != nodes_.end() && it->second.scroll) {
        it->second.suppressSignal = true;
        it->second.scroll.ChangeView(nullptr, 0.0, nullptr);
        it->second.suppressSignal = false;
      }
    } else {
      // nav-*/list-*/create-platform-view/layout/batch-update —
      // caps ausentes en M1 → warn-once honesto, nunca silencio.
      warnOnce(unknownOps_, "op", name);
    }
    } catch (winrt::hresult_error const &e) {
      JSValue dump = JS_JSONStringify(ctx, op, JS_UNDEFINED, JS_UNDEFINED);
      const char *ds = JS_ToCString(ctx, dump);
      dlog("[elur] op %s id=%d hr=0x%08x %ls op=%s\n", name.c_str(), id,
           (unsigned)e.code().value, e.message().c_str(),
           ds ? ds : "?");
      if (ds)
        JS_FreeCString(ctx, ds);
      JS_FreeValue(ctx, dump);
      throw;
    } catch (std::exception const &e) {
      dlog("[elur] op %s id=%d std: %s\n", name.c_str(), id, e.what());
      throw;
    }
    JS_FreeValue(ctx, op);
  }
  JS_FreeValue(ctx, ops);

  try {
    relayout();
  } catch (winrt::hresult_error const &e) {
    dlog("[elur] relayout hr=0x%08x %ls\n", (unsigned)e.code().value,
         e.message().c_str());
    throw;
  }
  int frame = jsInt(ctx, v, "frame");
  char fbuf[32];
  snprintf(fbuf, sizeof(fbuf), "%d", frame);
  cb_.callHandlerStr("__elur_commit_ack", fbuf);
}

// ── Ciclo de vida ──────────────────────────────────────────────────

void WinApplicator::init(const muxc::Canvas &root, const HostOptions &opts,
                         HostCallbacks cb) {
  root_ = root;
  cb_ = std::move(cb);
  vpW_ = opts.width;
  vpH_ = opts.height;
  yoga::init();
  yoga::setViewport((float)vpW_, (float)vpH_, rtl_);
  yoga::setMeasureHook([this](int id, float w, int wMode, float h,
                              int hMode, float &ow, float &oh) {
    measureLeaf(id, w, wMode, h, hMode, ow, oh);
  });
}

void WinApplicator::setViewport(int w, int h) {
  vpW_ = w;
  vpH_ = h;
  yoga::setViewport((float)w, (float)h, rtl_);
  relayout();
  if (!densityReported_) {
    densityReported_ = true;
    cb_.callHandlerStr("onDensity", "1");
  }
  if (h > 0) {
    char buf[32];
    snprintf(buf, sizeof(buf), "%d", h);
    cb_.callHandlerStr("onViewportResize", buf);
  }
}

void WinApplicator::setRtl(bool rtl) {
  rtl_ = rtl;
  yoga::setViewport((float)vpW_, (float)vpH_, rtl);
}

void WinApplicator::shutdown() {
  std::vector<int> ids;
  ids.reserve(nodes_.size());
  for (auto &kv : nodes_)
    ids.push_back(kv.first);
  for (int id : ids)
    deleteNode(id);
  nodes_.clear();
  yoga::shutdown();
}

} // namespace elur
