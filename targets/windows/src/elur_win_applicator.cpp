// elur_win_applicator.cpp — ver header. M1: tipos box/column/row/
// text/button/text-input/switch/scroll-view/image/stack (fallback a
// contenedor); eventos press/input/change/submit/scroll; estilos
// visuales bg/color/fontSize/fontWeight/borderRadius/borders/opacity/
// textAlign/padding-visual; resto → warnOnce honesto.

#include "elur_win_applicator.h"

#include "elur_js.h"
#include "elur_modules.h"
#include "elur_layout_host.h"

#include <algorithm>
#include <cctype>
#include <climits>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <winrt/Microsoft.UI.Dispatching.h>
#include <winrt/Microsoft.UI.Input.h>
#include <winrt/Microsoft.UI.Text.h>
#include <winrt/Microsoft.UI.Xaml.Automation.Peers.h>
#include <winrt/Microsoft.UI.Xaml.Automation.h>
#include <winrt/Microsoft.UI.Xaml.Controls.Primitives.h>
#include <winrt/Microsoft.UI.Xaml.Documents.h>
#include <winrt/Microsoft.UI.Xaml.Input.h>
#include <winrt/Microsoft.UI.Xaml.Media.Animation.h>
#include <winrt/Microsoft.UI.Xaml.Media.Imaging.h>
#include <winrt/Microsoft.UI.Xaml.Media.h>
#include <winrt/Windows.Foundation.Collections.h>
#include <winrt/Windows.Foundation.Numerics.h>
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.Security.Cryptography.h>
#include <winrt/Windows.Storage.Streams.h>
#include <winrt/Windows.System.h>
#include <winrt/Windows.UI.Core.h>
#include <winrt/Windows.UI.h>
#include <winrt/base.h>

namespace wf = winrt::Windows::Foundation;
namespace wu = winrt::Windows::UI;
namespace wut = winrt::Microsoft::UI::Text;
namespace mui = winrt::Microsoft::UI::Input;
namespace muxd = winrt::Microsoft::UI::Xaml::Documents;
namespace muxm = winrt::Microsoft::UI::Xaml::Media;
namespace muxi = winrt::Microsoft::UI::Xaml::Input;
namespace mud = winrt::Microsoft::UI::Dispatching;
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
  auto dup = [](int h) { return h * 16 + h; };
  if (s == "transparent") {
    ok = true;
    return wu::Color{0, 0, 0, 0};
  }
  if (s.size() == 4 && s[0] == '#') {
    // #rgb shorthand — Color.parseColor (android) y gdk_rgba_parse
    // (GTK) lo aceptan; el wire lo emite verbatim.
    int r = hex(s[1]), g = hex(s[2]), b = hex(s[3]);
    if (r < 0 || g < 0 || b < 0) return {};
    ok = true;
    return wu::Color{255, (uint8_t)dup(r), (uint8_t)dup(g),
                     (uint8_t)dup(b)};
  }
  if (s.size() == 5 && s[0] == '#') {
    int a = hex(s[1]), r = hex(s[2]), g = hex(s[3]), b = hex(s[4]);
    if (a < 0 || r < 0 || g < 0 || b < 0) return {};
    ok = true;
    return wu::Color{(uint8_t)dup(a), (uint8_t)dup(r), (uint8_t)dup(g),
                     (uint8_t)dup(b)};
  }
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
  if (s.rfind("rgba(", 0) == 0 && s.size() > 6) {
    int r = 0, g = 0, b = 0;
    double a = 1.0;
    if (sscanf_s(s.c_str() + 5, "%d,%d,%d,%lf", &r, &g, &b, &a) == 4) {
      ok = true;
      int alpha = std::clamp((int)std::lround(a * 255.0), 0, 255);
      return wu::Color{(uint8_t)alpha, (uint8_t)r, (uint8_t)g, (uint8_t)b};
    }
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

namespace {

// VirtualKey → nombre DOM `KeyboardEvent.key` (ADR-0159/0179 — misma
// tabla que elurDomKeyName en el host GTK: "Return"→"Enter",
// "Left"→"ArrowLeft"; letras en minúscula, el shift llega en mods).
std::string domKeyName(winrt::Windows::System::VirtualKey k) {
  namespace vk = winrt::Windows::System;
  switch (k) {
  case vk::VirtualKey::Enter: return "Enter";
  case vk::VirtualKey::Tab: return "Tab";
  case vk::VirtualKey::Back: return "Backspace";
  case vk::VirtualKey::Delete: return "Delete";
  case vk::VirtualKey::Left: return "ArrowLeft";
  case vk::VirtualKey::Right: return "ArrowRight";
  case vk::VirtualKey::Up: return "ArrowUp";
  case vk::VirtualKey::Down: return "ArrowDown";
  case vk::VirtualKey::Home: return "Home";
  case vk::VirtualKey::End: return "End";
  case vk::VirtualKey::PageUp: return "PageUp";
  case vk::VirtualKey::PageDown: return "PageDown";
  case vk::VirtualKey::Escape: return "Escape";
  case vk::VirtualKey::Space: return " ";
  case vk::VirtualKey::Shift:
  case vk::VirtualKey::LeftShift:
  case vk::VirtualKey::RightShift: return "Shift";
  case vk::VirtualKey::Control:
  case vk::VirtualKey::LeftControl:
  case vk::VirtualKey::RightControl: return "Control";
  case vk::VirtualKey::Menu:
  case vk::VirtualKey::LeftMenu:
  case vk::VirtualKey::RightMenu: return "Alt";
  case vk::VirtualKey::LeftWindows:
  case vk::VirtualKey::RightWindows: return "Meta";
  case vk::VirtualKey::Add: return "+";
  default: break;
  }
  int i = (int)k;
  if (i >= 'A' && i <= 'Z')
    return std::string(1, (char)tolower(i));
  if (i >= '0' && i <= '9')
    return std::string(1, (char)i);
  if (i >= 0x70 && i <= 0x87) // F1..F24
    return "F" + std::to_string(i - 0x6f);
  return "";
}

bool modDown(winrt::Windows::System::VirtualKey a,
             winrt::Windows::System::VirtualKey b,
             winrt::Windows::System::VirtualKey c) {
  // InputKeyboardSource (Microsoft.UI.Input) es el API para WinUI 3
  // desktop — CoreWindow.GetForCurrentThread devuelve null en apps de
  // escritorio (solo existe en UWP) y los modificadores no se leen.
  namespace wuc = winrt::Windows::UI::Core;
  auto down = [](winrt::Windows::System::VirtualKey k) {
    return (mui::InputKeyboardSource::GetKeyStateForCurrentThread(k) &
            wuc::CoreVirtualKeyStates::Down) != wuc::CoreVirtualKeyStates::None;
  };
  return down(a) || down(b) || down(c);
}

// Espejo de src/ir/shortcut.ts (ADR-0179): forma canónica
// `ctrl+alt+shift+meta+tecla`. El host no parsea combos de autor —
// construye esta forma desde la tecla y compara strings.
std::string keyToken(std::string k) {
  if (k == " ")
    return "space";
  if (k == "+")
    return "plus";
  for (auto &c : k)
    c = (char)tolower((unsigned char)c);
  return k;
}

std::string comboOf(winrt::Windows::System::VirtualKey k) {
  namespace vk = winrt::Windows::System;
  std::string c;
  if (modDown(vk::VirtualKey::Control, vk::VirtualKey::LeftControl,
              vk::VirtualKey::RightControl))
    c += "ctrl+";
  if (modDown(vk::VirtualKey::Menu, vk::VirtualKey::LeftMenu,
              vk::VirtualKey::RightMenu))
    c += "alt+";
  if (modDown(vk::VirtualKey::Shift, vk::VirtualKey::LeftShift,
              vk::VirtualKey::RightShift))
    c += "shift+";
  if (modDown(vk::VirtualKey::LeftWindows, vk::VirtualKey::RightWindows,
              vk::VirtualKey::LeftWindows))
    c += "meta+";
  return c + keyToken(domKeyName(k));
}

// En edición solo disparan combos con ctrl/alt/meta, Escape o F1-F24
// (misma regla que el host GTK — el resto se lo queda el TextBox).
bool firesWhileEditing(const std::string &combo) {
  if (combo.rfind("ctrl+", 0) == 0 || combo.rfind("alt+", 0) == 0 ||
      combo.find("meta+") != std::string::npos)
    return true;
  std::string key = combo.substr(
      combo.rfind('+') == std::string::npos ? 0 : combo.rfind('+') + 1);
  if (key == "escape")
    return true;
  if (key.size() >= 2 && key[0] == 'f') {
    int n = atoi(key.c_str() + 1);
    return n >= 1 && n <= 24 && std::to_string(n) == key.substr(1);
  }
  return false;
}

} // namespace

// `variant` del switch (ADR-0216): ToggleSwitch ≠ CheckBox ≠
// RadioButton — hay que recrear el control, copiar estado y
// reinsertarlo en el índice que ocupaba el anterior.
void WinApplicator::swapVariant(WinNode &n, const std::string &v) {
  std::string want = v.empty() ? "switch" : v;
  if (want == n.variant && n.swEl)
    return;
  bool on = false;
  if (n.sw)
    on = n.sw.IsOn();
  else if (n.check)
    on = n.check.IsChecked() && n.check.IsChecked().Value();
  else if (n.radio)
    on = n.radio.IsChecked() && n.radio.IsChecked().Value();
  mux::UIElement fresh{nullptr};
  if (want == "checkbox") {
    if (!n.check)
      n.check = muxc::CheckBox();
    fresh = n.check;
  } else if (want == "radio") {
    if (!n.radio)
      n.radio = muxc::RadioButton();
    fresh = n.radio;
  } else if (want == "switch") {
    if (!n.sw) {
      n.sw = muxc::ToggleSwitch();
      n.sw.OnContent(nullptr);
      n.sw.OffContent(nullptr);
    }
    fresh = n.sw;
  } else {
    warnOnce(unknownProps_, "prop", "variant=" + v + "@switch");
    return;
  }
  // El host (n.el) es permanente — el swap cambia solo su contenido;
  // la geometría vive en el host, no en el control intercambiado.
  if (auto cur = n.host.Content().try_as<mux::UIElement>()) {
    if (cur == fresh)
      return;
    if (auto cf = cur.try_as<mux::FrameworkElement>())
      if (auto nf = fresh.try_as<mux::FrameworkElement>()) {
        nf.Width(cf.Width());
        nf.Height(cf.Height());
      }
  }
  n.host.Content(fresh);
  n.swEl = fresh;
  n.variant = want;
  // Reaplicar estado y label conocidos.
  n.suppressSignal = true;
  if (n.sw)
    n.sw.IsOn(on);
  else if (n.check && n.check == fresh)
    n.check.IsChecked(
        winrt::box_value(on).as<wf::IReference<bool>>());
  else if (n.radio && n.radio == fresh)
    n.radio.IsChecked(
        winrt::box_value(on).as<wf::IReference<bool>>());
  n.suppressSignal = false;
  if (!n.textValue.empty() && n.check && n.check == fresh)
    n.check.Content(winrt::box_value(hs(n.textValue)));
  if (!n.textValue.empty() && n.radio && n.radio == fresh)
    n.radio.Content(winrt::box_value(hs(n.textValue)));
  wireCheckLike(n.id, n);
  yoga::nodeSetText(n.id); // la medida cambia con el control nuevo
}

// Cablea change/input sobre el control switch-like activo
// (Toggled en ToggleSwitch; Checked/Unchecked en CheckBox/RadioButton).
// Control interactivo del nodo para foco/tabstop — el específico del
// tipo si existe; si no, el host (ContentControl sí es Control).
static muxc::Control innerCtl(WinNode &n) {
  if (n.input)
    return n.input;
  if (n.button)
    return n.button;
  if (n.swEl)
    if (auto c = n.swEl.try_as<muxc::Control>())
      return c;
  if (n.slider)
    return n.slider;
  return n.el ? n.el.try_as<muxc::Control>() : nullptr;
}

void WinApplicator::wireCheckLike(int id, WinNode &n) {
  auto emitChecked = [this, id]() {
    auto i = nodes_.find(id);
    if (i == nodes_.end() || i->second.suppressSignal)
      return;
    WinNode &nn = i->second;
    const char *ev = nn.events.count("change") ? "change" : "input";
    auto eb = nn.events.find(ev);
    if (eb == nn.events.end())
      return;
    bool on = nn.sw         ? nn.sw.IsOn()
              : nn.check    ? (nn.check.IsChecked() &&
                               nn.check.IsChecked().Value())
              : nn.radio    ? (nn.radio.IsChecked() &&
                               nn.radio.IsChecked().Value())
                            : false;
    emitEvent(nn, ev, "user",
              std::string("{\"value\":") + (on ? "true" : "false") + "}",
              eb->second);
  };
  if (n.sw && !n.tokToggle.value)
    n.tokToggle = n.sw.Toggled(
        [emitChecked](auto const &, auto const &) { emitChecked(); });
  if (n.check) {
    if (!n.tokCheckOn.value)
      n.tokCheckOn = n.check.Checked(
          [emitChecked](auto const &, auto const &) { emitChecked(); });
    if (!n.tokCheckOff.value)
      n.tokCheckOff = n.check.Unchecked(
          [emitChecked](auto const &, auto const &) { emitChecked(); });
  }
  if (n.radio) {
    if (!n.tokRadioOn.value)
      n.tokRadioOn = n.radio.Checked(
          [emitChecked](auto const &, auto const &) { emitChecked(); });
    if (!n.tokRadioOff.value)
      n.tokRadioOff = n.radio.Unchecked(
          [emitChecked](auto const &, auto const &) { emitChecked(); });
  }
}

// pull-to-refresh (ADR-0216): RefreshContainer envuelve al
// ScrollViewer — se crea al primer attach `refresh` / prop
// `refreshing` para no alterar scrolls sin el gesto.
void WinApplicator::ensureRefresh(WinNode &n) {
  if (n.refresh || !n.scroll || !n.border)
    return;
  warnOnce(unknownProps_, "prop", "refresh-skip-bisect@scroll-view");
  return;
  auto rc = muxc::RefreshContainer();
  n.border.Child(rc);
  rc.Content(n.scroll);
  n.refresh = rc;
  int id = n.id;
  n.tokRefresh = rc.RefreshRequested(
      [this, id](auto const &, auto const &) {
        auto i = nodes_.find(id);
        if (i == nodes_.end() || i->second.suppressSignal)
          return;
        auto eb = i->second.events.find("refresh");
        if (eb != i->second.events.end())
          emitEvent(i->second, "refresh", "user", "{}", eb->second);
      });
}

// ── Fábrica por tipo IR ────────────────────────────────────────────

void WinApplicator::createNode(int id, const std::string &type) {
  WinNode n;
  n.id = id;
  n.type = type;

  // Todo nodo queda bajo un ElurHost (peer UIA propio — elur_uia_host.h);
  // el contenido visible es el Border de chrome o el control directo.
  // El impl queda retenido como com_ptr: sobre un objeto composable no
  // hay ruta projected→impl (get_self exige produce<D,IRuntimeClass>
  // como base y el runtime class lo aporta el objeto interior).
  auto withHost = [&](mux::UIElement content) {
    auto hostImpl = winrt::make_self<ElurHost>();
    n.host = *hostImpl;
    // ContentControl alinea Left/Top por defecto: sin Stretch el control
    // interior (Button/TextBox/Slider) queda en su DesiredSize mínimo
    // en (0,0) en vez de cubrir el rect w×h calculado por Yoga.
    n.host.Padding(Thickness{0, 0, 0, 0});
    n.host.MinWidth(0);
    n.host.MinHeight(0);
    n.host.HorizontalContentAlignment(mux::HorizontalAlignment::Stretch);
    n.host.VerticalContentAlignment(mux::VerticalAlignment::Stretch);
    if (content)
      n.host.Content(content);
    n.el = n.host;
    n.a11y = hostImpl->a11y;
    n.a11y->invoke = [this, id](const char *act) {
      onA11yInvoke(id, act);
    };
  };
  auto withBorder = [&](mux::UIElement content) {
    n.border = muxc::Border();
    if (content)
      n.border.Child(content);
    withHost(n.border);
  };

  if (type == "text") {
    n.textBlock = muxc::TextBlock();
    n.textBlock.TextWrapping(mux::TextWrapping::Wrap);
    withBorder(n.textBlock);
  } else if (type == "button") {
    n.button = muxc::Button();
    // ADR-0125: neutraliza el cromo WinUI (borde 1px, CornerRadius 4,
    // fondo gris, padding 11,5,11,6 y visuales hover/press opacos) —
    // la apariencia sale íntegra del estilo Elur, igual que Android/GTK.
    auto clear = muxm::SolidColorBrush(wu::Color{0, 0, 0, 0});
    n.button.MinWidth(0);
    n.button.MinHeight(0);
    n.button.Padding(Thickness{0, 0, 0, 0});
    n.button.BorderThickness(Thickness{0, 0, 0, 0});
    n.button.CornerRadius(mux::CornerRadius{0, 0, 0, 0});
    n.button.Background(clear);
    n.button.BorderBrush(clear);
    auto res = n.button.Resources();
    res.Insert(winrt::box_value(L"ButtonBackgroundPointerOver"), clear);
    res.Insert(winrt::box_value(L"ButtonBackgroundPressed"), clear);
    res.Insert(winrt::box_value(L"ButtonBackgroundDisabled"), clear);
    res.Insert(winrt::box_value(L"ButtonBorderBrushPointerOver"), clear);
    res.Insert(winrt::box_value(L"ButtonBorderBrushPressed"), clear);
    res.Insert(winrt::box_value(L"ButtonBorderBrushDisabled"), clear);
    withHost(n.button);
  } else if (type == "text-input") {
    n.input = muxc::TextBox();
    withHost(n.input);
  } else if (type == "switch") {
    n.sw = muxc::ToggleSwitch();
    n.sw.OnContent(nullptr);
    n.sw.OffContent(nullptr);
    n.swEl = n.sw;
    withHost(n.sw);
  } else if (type == "slider") {
    n.slider = muxc::Slider();
    withHost(n.slider);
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
    // ADR-0204: resultados materializados en flags; el attach-event de
    // load/error hace replay (el attach llega tras la carga).
    n.tokImgOpen = n.image.ImageOpened(
        [this, id](auto const &, auto const &) {
          auto i = nodes_.find(id);
          if (i == nodes_.end())
            return;
          WinNode &nn = i->second;
          nn.imgLoaded = true;
          nn.imgFailed = false;
          nn.imgW = (int)nn.image.ActualWidth();
          nn.imgH = (int)nn.image.ActualHeight();
          auto eb = nn.events.find("load");
          if (eb != nn.events.end()) {
            char buf[96];
            snprintf(buf, sizeof(buf), "{\"width\":%d,\"height\":%d%s}",
                     nn.imgW, nn.imgH,
                     nn.imgLoadFallback ? ",\"fallback\":true" : "");
            emitEvent(nn, "load", "program", buf, eb->second);
          }
        });
    n.tokImgFail = n.image.ImageFailed(
        [this, id](auto const &, auto const &) {
          auto i = nodes_.find(id);
          if (i == nodes_.end())
            return;
          WinNode &nn = i->second;
          if (!nn.fallbackSrc.empty() && !nn.imgFailFallback) {
            // fallbackSrc (ADR-0204): primer fallo → reintenta con el
            // respaldo y marca la procedencia para el payload.
            nn.imgFailFallback = true;
            nn.imgLoadFallback = true;
            try {
              muxm::Imaging::BitmapImage fb;
              fb.UriSource(wf::Uri(hs(nn.fallbackSrc)));
              nn.image.Source(fb);
            } catch (...) {
            }
            return;
          }
          nn.imgFailed = true;
          auto eb = nn.events.find("error");
          if (eb != nn.events.end()) {
            std::string d = "{\"message\":\"image load failed\"";
            if (nn.imgFailFallback)
              d += ",\"fallback\":true";
            d += "}";
            emitEvent(nn, "error", "program", d, eb->second);
          }
        });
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
  if (n.slider && n.tokSlider.value)
    n.slider.ValueChanged(n.tokSlider);
  if (n.check) {
    if (n.tokCheckOn.value)
      n.check.Checked(n.tokCheckOn);
    if (n.tokCheckOff.value)
      n.check.Unchecked(n.tokCheckOff);
  }
  if (n.radio) {
    if (n.tokRadioOn.value)
      n.radio.Checked(n.tokRadioOn);
    if (n.tokRadioOff.value)
      n.radio.Unchecked(n.tokRadioOff);
  }
  if (n.image) {
    if (n.tokImgOpen.value)
      n.image.ImageOpened(n.tokImgOpen);
    if (n.tokImgFail.value)
      n.image.ImageFailed(n.tokImgFail);
  }
  if (n.refresh && n.tokRefresh.value)
    n.refresh.RefreshRequested(n.tokRefresh);
  detachVisual(n.el);
  nodes_.erase(it);
  yoga::nodeDelete(id);
}

// ── Texto / props / estilos ────────────────────────────────────────

// UTF-8 → UTF-16: los offsets de `spans` (ADR-0147) son unidades
// UTF-16 sobre el texto renderizado, igual que hstring/wchar.
std::wstring ws(const std::string &s) {
  int n = MultiByteToWideChar(CP_UTF8, 0, s.c_str(), (int)s.size(),
                              nullptr, 0);
  std::wstring w((size_t)n, L'\0');
  MultiByteToWideChar(CP_UTF8, 0, s.c_str(), (int)s.size(), w.data(), n);
  return w;
}

winrt::hstring hsw(std::wstring_view v) {
  return winrt::hstring(v.data(), (uint32_t)v.size());
}

// Subset TEXT_SPAN_STYLE_KEYS (ADR-0147); backgroundColor no tiene
// equivalente en Span — se ignora (approx).
void spanStyle(const WinSpan &sp, muxd::TextElement const &el) {
  namespace wuct = winrt::Windows::UI::Text;
  for (auto const &[k, v] : sp.style) {
    if (k == "color") {
      if (auto b = brushOf(v))
        el.Foreground(b);
    } else if (k == "fontSize") {
      el.FontSize(pxOf(v));
    } else if (k == "fontWeight") {
      int wgt = v == "bold" ? 700 : v == "normal" ? 400 : atoi(v.c_str());
      wuct::FontWeight fw;
      fw.Weight = (uint16_t)std::clamp(wgt, 1, 999);
      el.FontWeight(fw);
    } else if (k == "fontStyle") {
      if (v == "italic")
        el.FontStyle(wuct::FontStyle::Italic);
      else if (v == "oblique")
        el.FontStyle(wuct::FontStyle::Oblique);
    } else if (k == "textDecoration") {
      if (v == "underline")
        el.TextDecorations(wuct::TextDecorations::Underline);
      else if (v == "line-through")
        el.TextDecorations(wuct::TextDecorations::Strikethrough);
      else
        el.TextDecorations(wuct::TextDecorations::None);
    } else if (k == "fontFamily") {
      el.FontFamily(muxm::FontFamily(hs(v)));
    }
  }
}

// Construye el árbol de spans desde la lista plana ordenada
// (s asc, e desc): los que siguen a un span dentro de su rango son
// sus hijos — el resto, sus hermanos.
void treeify(const std::vector<WinSpan> &flat, size_t &i, int lo,
             int hi, std::vector<WinSpan> &dst) {
  while (i < flat.size() && flat[i].s >= lo && flat[i].e <= hi) {
    WinSpan cur = flat[i++];
    treeify(flat, i, cur.s, cur.e, cur.kids);
    dst.push_back(std::move(cur));
  }
}

// Emite Run/Span/Hyperlink en `out` para el rango [lo,hi): huecos
// como Run plano y cada span como Span (o Hyperlink si href) con sus
// kids anidados dentro — los rangos se clampean (ADR-0147).
void emitSpanRange(const std::wstring &t, int lo, int hi,
                   const std::vector<WinSpan> &inside,
                   muxd::InlineCollection const &out, WinApplicator *self) {
  int pos = lo;
  auto run = [&](int a, int b) {
    auto r = muxd::Run();
    r.Text(hsw(std::wstring_view(t).substr((size_t)a, (size_t)(b - a))));
    out.Append(r);
  };
  for (const WinSpan &sp : inside) {
    int s = std::clamp(sp.s, lo, hi);
    int e = std::clamp(sp.e, s, hi);
    if (s > pos)
      run(pos, s);
    muxd::Span sub{nullptr};
    if (sp.href.empty()) {
      sub = muxd::Span();
    } else {
      // ADR-0133/0147: el handler JS decide interna vs openUrl.
      muxd::Hyperlink hl;
      std::string url = sp.href;
      auto self_ = self;
      hl.Click([self_, url](auto const &,
                            muxd::HyperlinkClickEventArgs const &) {
        self_->cb_.callHandlerStr("__elur_span_href", url.c_str());
      });
      sub = hl;
    }
    spanStyle(sp, sub);
    emitSpanRange(t, s, e, sp.kids, sub.Inlines(), self);
    out.Append(sub);
    pos = e;
  }
  if (pos < hi)
    run(pos, hi);
}

void WinApplicator::applySpans(WinNode &n) {
  if (!n.textBlock)
    return;
  auto inlines = n.textBlock.Inlines();
  inlines.Clear();
  if (n.spans.empty()) {
    n.textBlock.Text(hs(n.textValue));
    return;
  }
  std::wstring t = ws(n.textValue);
  emitSpanRange(t, 0, (int)t.size(), n.spans, inlines, this);
}

void WinApplicator::updateText(WinNode &n, const std::string &val) {
  n.textValue = val;
  if (n.textBlock) {
    if (!n.spans.empty())
      applySpans(n);
    else
      n.textBlock.Text(hs(val));
  }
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
  } else if (n.check) {
    n.check.Content(winrt::box_value(hs(val)));
  } else if (n.radio) {
    n.radio.Content(winrt::box_value(hs(val)));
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
      namespace wss = winrt::Windows::Storage::Streams;
      // Image no repinta cuando un stream asignado antes de decodificar
      // completa tarde — con streams la Source se asigna tras el decode
      // (Completed retiene ras+bi; el lookup cubre nodos borrados).
      int nid = n.id;
      auto dq = n.image.DispatcherQueue();
      auto assignDecoded =
          [this, nid, bi, dq](wss::InMemoryRandomAccessStream const &ras) {
            bi.SetSourceAsync(ras).Completed(
                [this, nid, bi, ras, dq](auto const &,
                                         wf::AsyncStatus st) {
                  // Completed puede correr en threadpool (decode
                  // asíncrono); Source solo se asigna en UI thread.
                  dq.TryEnqueue(mud::DispatcherQueuePriority::Normal,
                                mud::DispatcherQueueHandler(
                                    [this, nid, bi, st]() {
                                      auto i = nodes_.find(nid);
                                      if (i == nodes_.end() ||
                                          !i->second.image)
                                        return;
                                      if (st ==
                                          wf::AsyncStatus::Completed) {
                                        i->second.image.Source(bi);
                                        return;
                                      }
                                      auto eb = i->second.events.find(
                                          "error");
                                      if (eb != i->second.events.end())
                                        emitEvent(
                                            i->second, "error",
                                            "program",
                                            "{\"message\":\"image load "
                                            "failed\"}",
                                            eb->second);
                                    }));
                });
          };
      // BitmapImage.UriSource no acepta data: URIs (WinUI) — el payload
      // va por stream en memoria, igual que el decode de GTK (ADR-0071).
      if (src.rfind("data:", 0) == 0) {
        auto comma = src.find(',');
        std::string b64 =
            comma == std::string::npos ? "" : src.substr(comma + 1);
        namespace wsc = winrt::Windows::Security::Cryptography;
        wss::InMemoryRandomAccessStream ras;
        ras.WriteAsync(
               wsc::CryptographicBuffer::DecodeFromBase64String(hs(b64)))
            .get();
        ras.Seek(0);
        assignDecoded(ras);
      } else if (src.find(":/") == std::string::npos &&
                 src.find(":\\") == std::string::npos) {
        // Sin esquema URI (asset empaquetado o ruta de disco): path
        // relativo al cwd, como gdk_texture_new_from_filename en GTK.
        // UriSource no soporta file:// en apps unpackaged — va por
        // stream, igual que el path data:.
        char abs[MAX_PATH];
        DWORD len = GetFullPathNameA(src.c_str(), MAX_PATH, abs, nullptr);
        if (len == 0 || len >= MAX_PATH)
          throw winrt::hresult_error(E_INVALIDARG);
        std::ifstream f(abs, std::ios::binary);
        std::string bytes((std::istreambuf_iterator<char>(f)),
                          std::istreambuf_iterator<char>());
        if (bytes.empty())
          throw winrt::hresult_error(HRESULT_FROM_WIN32(
              ERROR_FILE_NOT_FOUND));
        namespace wsc = winrt::Windows::Security::Cryptography;
        wss::InMemoryRandomAccessStream ras;
        ras.WriteAsync(
               wsc::CryptographicBuffer::CreateFromByteArray(
                   winrt::array_view<const uint8_t>(
                       reinterpret_cast<const uint8_t *>(
                           bytes.data()),
                       (uint32_t)bytes.size())))
            .get();
        ras.Seek(0);
        assignDecoded(ras);
      } else {
        bi.UriSource(wf::Uri(hs(src)));
        n.image.Source(bi);
      }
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
  if (key == "checked" && (n.check || n.radio)) {
    n.suppressSignal = true;
    auto b = winrt::box_value(JS_ToBool(ctx, val))
                 .as<wf::IReference<bool>>();
    if (n.check)
      n.check.IsChecked(b);
    else
      n.radio.IsChecked(b);
    n.suppressSignal = false;
    return;
  }
  if (key == "variant" && n.type == "switch") {
    swapVariant(n, jsStr(ctx, val));
    return;
  }
  if (key == "value" && n.slider) {
    n.suppressSignal = true;
    double v = 0;
    JS_ToFloat64(ctx, &v, val);
    n.slider.Value(v);
    n.suppressSignal = false;
    return;
  }
  if (key == "min" && n.slider) {
    double v = 0;
    JS_ToFloat64(ctx, &v, val);
    n.slider.Minimum(v);
    return;
  }
  if (key == "max" && n.slider) {
    double v = 0;
    JS_ToFloat64(ctx, &v, val);
    n.slider.Maximum(v);
    return;
  }
  if (key == "step" && n.slider) {
    double v = 1;
    JS_ToFloat64(ctx, &v, val);
    if (v > 0.0) {
      n.slider.StepFrequency(v);
      n.slider.SmallChange(v);
    }
    return;
  }
  if (key == "fallbackSrc" && n.image) {
    n.fallbackSrc = jsStr(ctx, val);
    return;
  }
  // ─ Estado / foco / a11y genérico (AutomationProperties) ──
  if (key == "disabled") {
    if (n.el) {
      bool b = JS_ToBool(ctx, val);
      n.el.IsHitTestVisible(!b);
      if (auto c = n.el.try_as<muxc::Control>())
        c.IsEnabled(!b);
    }
    return;
  }
  if (key == "focused") {
    // El foco programático va al control interactivo del nodo — el
    // host (ContentControl) no es focusable por sí mismo.
    if (JS_ToBool(ctx, val)) {
      if (auto c = innerCtl(n)) {
        // Focus() exige elemento en el árbol + ventana activa — si el
        // op llega antes del insert/Loaded, difiere a baja prioridad.
        if (!c.Focus(mux::FocusState::Programmatic)) {
          namespace mud = winrt::Microsoft::UI::Dispatching;
          if (auto dq = c.DispatcherQueue())
            dq.TryEnqueue(mud::DispatcherQueuePriority::Low,
                          mud::DispatcherQueueHandler([c]() {
                            c.Focus(mux::FocusState::Programmatic);
                          }));
        }
      }
    }
    return;
  }
  if (key == "focusable") {
    if (auto c = innerCtl(n))
      c.IsTabStop(JS_ToBool(ctx, val));
    return;
  }
  if (key == "label") {
    auto nm = hs(jsStr(ctx, val));
    if (n.el)
      mux::Automation::AutomationProperties::SetName(n.el, nm);
    // El widget real es el control interno (Edit/Button…): el lector
    // de pantalla anuncia su Name, no el del wrapper Custom — igual
    // que gtk_accessible nombre al entry en GTK.
    if (auto ic = innerCtl(n))
      mux::Automation::AutomationProperties::SetName(ic, nm);
    return;
  }
  if (key == "hint") {
    if (n.el)
      mux::Automation::AutomationProperties::SetHelpText(
          n.el, hs(jsStr(ctx, val)));
    return;
  }
  if (key == "live") {
    if (n.el) {
      std::string v = jsStr(ctx, val);
      namespace peers = mux::Automation::Peers;
      mux::Automation::AutomationProperties::SetLiveSetting(
          n.el, v == "assertive"
                    ? peers::AutomationLiveSetting::Assertive
                    : peers::AutomationLiveSetting::Polite);
    }
    return;
  }
  if (key == "required") {
    if (n.el)
      mux::Automation::AutomationProperties::SetIsRequiredForForm(
          n.el, JS_ToBool(ctx, val));
    return;
  }
  if ((key == "valueMin" || key == "valueMax" || key == "valueNow") &&
      n.slider) {
    // UIA no tiene attached-prop de valor para elementos genéricos —
    // en nodos slider el rango ya lo expone RangeValuePattern;
    // materializan sobre el propio widget.
    double v = 0;
    JS_ToFloat64(ctx, &v, val);
    if (key == "valueMin")
      n.slider.Minimum(v);
    else if (key == "valueMax")
      n.slider.Maximum(v);
    else {
      n.suppressSignal = true;
      n.slider.Value(v);
      n.suppressSignal = false;
    }
    return;
  }
  if (key == "invalid") {
    // UIA IsDataValidForForm=false ≡ aria-invalid=true (ADR-0152).
    if (n.el)
      mux::Automation::AutomationProperties::SetIsDataValidForForm(
          n.el, !JS_ToBool(ctx, val));
    return;
  }
  if (key == "selected" || key == "expanded" || key == "valueText") {
    // Estado → ElurA11y del host: el peer lo lee por patrón
    // (SelectionItem/ExpandCollapse/Value) — elur_uia_host.h.
    if (!n.a11y)
      return;
    bool isNull = JS_IsNull(val) || JS_IsUndefined(val);
    if (key == "selected") {
      n.a11y->hasSel = !isNull;
      n.a11y->sel = !isNull && JS_ToBool(ctx, val);
    } else if (key == "expanded") {
      n.a11y->hasExp = !isNull;
      n.a11y->exp = !isNull && JS_ToBool(ctx, val);
    } else {
      n.a11y->hasVal = !isNull;
      n.a11y->valueText = isNull ? L"" : hs(jsStr(ctx, val));
    }
    return;
  }
  if (key == "sticky") {
    // ADR-0150 — translationY por ViewChanged con clamp al padre
    // (mismo modelo que ElurScrollView en android).
    float th = 0;
    bool on = JS_ToBool(ctx, val);
    if (on && JS_IsNumber(val)) {
      double d = 0;
      JS_ToFloat64(ctx, &d, val);
      th = (float)d;
    }
    if (!on) {
      n.sticky = false;
      if (n.el)
        n.el.Translation(winrt::Windows::Foundation::Numerics::float3(
            0.f, 0.f, 0.f));
      if (n.stickyScroll && n.tokSticky.value)
        n.stickyScroll.ViewChanged(n.tokSticky);
      n.stickyScroll = nullptr;
      return;
    }
    n.sticky = true;
    n.stickyTop = th;
    ensureStickyScroll(n);
    return;
  }
  if (key == "accessible") {
    bool acc = JS_IsNull(val) || JS_IsUndefined(val) || JS_ToBool(ctx, val);
    if (n.a11y)
      n.a11y->hidden = !acc;
    if (n.el)
      mux::Automation::AutomationProperties::SetAccessibilityView(
          n.el, acc ? mux::Automation::Peers::AccessibilityView::Control
                    : mux::Automation::Peers::AccessibilityView::Raw);
    return;
  }
  if (key == "role") {
    // LocalizedControlType solo anuncia el rol al narrador — no cambia
    // comportamiento (igual que android role→contentDescription).
    if (n.el)
      mux::Automation::AutomationProperties::SetLocalizedControlType(
          n.el, hs(jsStr(ctx, val)));
    return;
  }
  if (key == "href") {
    // ADR-0133 — el reconciler ya convirtió href→press/openUrl; el
    // cursor de enlace no existe en este WASDK (ProtectedCursor ausente).
    return;
  }
  if (key == "as") {
    // Paridad views/Android/Linux: solo h1–h6 materializan rol
    // heading; el resto de etiquetas se ignora.
    std::string v = jsStr(ctx, val);
    if (n.el && v.size() == 2 && v[0] == 'h' && v[1] >= '1' &&
        v[1] <= '6')
      mux::Automation::AutomationProperties::SetHeadingLevel(
          n.el, (mux::Automation::Peers::AutomationHeadingLevel)(
                    v[1] - '0'));
    return;
  }
  if (key == "spans" && n.textBlock) {
    // ADR-0147 — array {start,end,style,href} normalizado por el
    // reconciler (orden s asc/e desc, anidación verificada); aquí solo
    // se construye el árbol por contención.
    n.spans.clear();
    std::vector<WinSpan> flat;
    int64_t len = 0;
    JS_GetLength(ctx, val, &len);
    for (int64_t i = 0; i < len; i++) {
      JSValue it = JS_GetPropertyInt64(ctx, val, i);
      WinSpan sp;
      sp.s = jsInt(ctx, it, "start");
      sp.e = jsInt(ctx, it, "end");
      sp.href = jsGetStr(ctx, it, "href");
      JSValue st = jsGet(ctx, it, "style");
      JSPropertyEnum *tab = nullptr;
      uint32_t plen = 0;
      if (JS_GetOwnPropertyNames(ctx, &tab, &plen, st,
                                 JS_GPN_STRING_MASK |
                                     JS_GPN_ENUM_ONLY) == 0) {
        for (uint32_t k = 0; k < plen; k++) {
          JSValue keyv = JS_AtomToString(ctx, tab[k].atom);
          std::string skey = jsStr(ctx, keyv);
          JS_FreeValue(ctx, keyv);
          JSValue sv = JS_GetProperty(ctx, st, tab[k].atom);
          sp.style[skey] = jsStr(ctx, sv);
          JS_FreeValue(ctx, sv);
          JS_FreeAtom(ctx, tab[k].atom);
        }
        js_free(ctx, tab);
      }
      JS_FreeValue(ctx, st);
      flat.push_back(std::move(sp));
      JS_FreeValue(ctx, it);
    }
    std::sort(flat.begin(), flat.end(),
              [](const WinSpan &a, const WinSpan &b) {
                return a.s < b.s || (a.s == b.s && a.e > b.e);
              });
    size_t idx = 0;
    treeify(flat, idx, 0, INT_MAX, n.spans);
    applySpans(n);
    return;
  }
  // ─ TextBlock ──
  if (key == "selectable" && n.textBlock) {
    n.textBlock.IsTextSelectionEnabled(JS_ToBool(ctx, val));
    return;
  }
  if (key == "maxLines" && n.textBlock) {
    double v = 0;
    JS_ToFloat64(ctx, &v, val);
    n.textBlock.MaxLines((int)v);
    return;
  }
  if (key == "textOverflow" && n.textBlock) {
    std::string v = jsStr(ctx, val);
    n.textBlock.TextTrimming(
        v == "ellipsis" ? mux::TextTrimming::CharacterEllipsis
        : v == "clip"   ? mux::TextTrimming::Clip
                        : mux::TextTrimming::None);
    return;
  }
  // ─ TextBox ──
  if (key == "maxlength" && n.input) {
    double v = 0;
    JS_ToFloat64(ctx, &v, val);
    n.input.MaxLength((int)v);
    return;
  }
  if (key == "spellcheck" && n.input) {
    n.input.IsSpellCheckEnabled(JS_ToBool(ctx, val));
    return;
  }
  if (key == "multiline" && n.input) {
    bool b = JS_ToBool(ctx, val);
    n.input.AcceptsReturn(b);
    if (b)
      n.input.TextWrapping(mux::TextWrapping::Wrap);
    return;
  }
  if (key == "rows" && n.input) {
    double v = 0;
    JS_ToFloat64(ctx, &v, val);
    if (v > 0) {
      // Aprox: TextBox no expone filas — MinHeight por línea
      // (fontSize*1.4 + chrome).
      double fs = n.fontSizePx > 0 ? n.fontSizePx : 14;
      n.inputMinH = (float)(v * fs * 1.4 + 16);
      n.input.MinHeight(n.inputMinH);
    }
    return;
  }
  if ((key == "keyboard" || key == "autocomplete") && n.input) {
    // `autocomplete` en desktop no tiene autofill de sistema —
    // InputScope es el hint más cercano (mismo vocabulario que
    // `keyboard`: email/tel/url/search/password).
    std::string v = jsStr(ctx, val);
    muxi::InputScopeNameValue kv = muxi::InputScopeNameValue::Default;
    if (v == "number" || v == "decimal")
      kv = muxi::InputScopeNameValue::Number;
    else if (v == "phone" || v == "tel")
      kv = muxi::InputScopeNameValue::TelephoneNumber;
    else if (v == "email")
      kv = muxi::InputScopeNameValue::EmailSmtpAddress;
    else if (v == "url")
      kv = muxi::InputScopeNameValue::Url;
    else if (v == "search")
      kv = muxi::InputScopeNameValue::Search;
    else if (v == "password" || v == "current-password")
      kv = muxi::InputScopeNameValue::Password;
    else if (v == "username")
      kv = muxi::InputScopeNameValue::NameOrPhoneNumber;
    else if (v == "name")
      kv = muxi::InputScopeNameValue::PersonalFullName;
    muxi::InputScope scope;
    scope.Names().Append(muxi::InputScopeName(kv));
    n.input.InputScope(scope);
    return;
  }
  if (key == "selection" && n.input) {
    // {start,end} objeto o número (caret colapsado).
    int s = 0, e = 0;
    if (JS_IsObject(val)) {
      s = jsInt(ctx, val, "start");
      e = jsInt(ctx, val, "end", s);
    } else {
      double v = 0;
      JS_ToFloat64(ctx, &v, val);
      s = e = (int)v;
    }
    n.input.SelectionStart(s);
    n.input.SelectionLength(std::max(0, e - s));
    return;
  }
  // ─ ScrollViewer ──
  if (key == "scrollTop" && n.scroll) {
    double v = 0;
    JS_ToFloat64(ctx, &v, val);
    n.suppressSignal = true;
    n.scroll.ChangeView(nullptr, v, nullptr, true);
    n.suppressSignal = false;
    return;
  }
  if (key == "scrollLeft" && n.scroll) {
    double v = 0;
    JS_ToFloat64(ctx, &v, val);
    n.suppressSignal = true;
    n.scroll.ChangeView(v, nullptr, nullptr, true);
    n.suppressSignal = false;
    return;
  }
  if (key == "horizontal" && n.scroll) {
    bool b = JS_ToBool(ctx, val);
    n.scroll.HorizontalScrollBarVisibility(
        b ? muxc::ScrollBarVisibility::Auto
          : muxc::ScrollBarVisibility::Disabled);
    return;
  }
  if ((key == "refreshing" || key == "refresh") && n.scroll) {
    ensureRefresh(n);
    if (key == "refreshing" && JS_ToBool(ctx, val))
      n.refresh.RequestRefresh();
    return;
  }
  if (key == "dir") {
    std::string dv = jsStr(ctx, val);
    yoga::nodeSetDir(n.id, dv == "rtl");
    // FlowDirection solo en hojas: en contenedores (n.inner = Canvas de
    // hijos posicionados por Yoga) invierte la interpretación de
    // Canvas.Left y cancela el RTL que Yoga ya aplicó — doble volteo.
    // En hojas sí aporta: bidi del texto y alineación start del control.
    if (!n.inner && n.el)
      if (auto fe = n.el.try_as<mux::FrameworkElement>())
        fe.FlowDirection(dv == "rtl"
                             ? mux::FlowDirection::RightToLeft
                             : mux::FlowDirection::LeftToRight);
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
    if (JS_IsNull(val) || JS_IsUndefined(val)) {
      yoga::nodeSetStyle(n.id, key, false, 0, "");
      n.visual.erase(key);
    } else if (JS_IsNumber(val)) {
      double num = 0;
      JS_ToFloat64(ctx, &num, val);
      yoga::nodeSetStyle(n.id, key, true, num, "");
      char buf[40];
      snprintf(buf, sizeof(buf), "%.6g", num);
      n.visual[key] = buf;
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
      else if (n.button) {
        n.button.Background(b);
        auto res = n.button.Resources();
        res.Insert(winrt::box_value(L"ButtonBackgroundPointerOver"), b);
        res.Insert(winrt::box_value(L"ButtonBackgroundPressed"), b);
        res.Insert(winrt::box_value(L"ButtonBackgroundDisabled"), b);
      } else if (n.input)
        n.input.Background(b);
      else if (n.sw)
        n.sw.Background(b);
    }
  } else if (n.button) {
    auto clear = muxm::SolidColorBrush(wu::Color{0, 0, 0, 0});
    n.button.Background(clear);
    auto res = n.button.Resources();
    res.Insert(winrt::box_value(L"ButtonBackgroundPointerOver"), clear);
    res.Insert(winrt::box_value(L"ButtonBackgroundPressed"), clear);
    res.Insert(winrt::box_value(L"ButtonBackgroundDisabled"), clear);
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
  // accentColor (ADR-0225): WinUI no expone tinte directo — se override
  // el theme resource por instancia (mismo patrón que el cromo de Button).
  // Tinte uniforme en todos los estados, paridad con el ColorStateList
  // de Android; sin la clave se retiran los overrides y vuelve el tema.
  {
    static const wchar_t *kSliderKeys[] = {
        L"SliderTrackValueFill", L"SliderTrackValueFillPointerOver",
        L"SliderTrackValueFillPressed", L"SliderTrackValueFillDisabled",
        L"SliderThumbBackground", L"SliderThumbBackgroundPointerOver",
        L"SliderThumbBackgroundPressed", L"SliderThumbBackgroundDisabled"};
    static const wchar_t *kCheckKeys[] = {
        L"CheckBoxCheckBackgroundFillChecked",
        L"CheckBoxCheckBackgroundFillCheckedPointerOver",
        L"CheckBoxCheckBackgroundFillCheckedPressed",
        L"CheckBoxCheckBackgroundFillCheckedDisabled",
        L"CheckBoxCheckBackgroundStrokeChecked",
        L"CheckBoxCheckBackgroundStrokeCheckedPointerOver",
        L"CheckBoxCheckBackgroundStrokeCheckedPressed",
        L"CheckBoxCheckBackgroundStrokeCheckedDisabled"};
    static const wchar_t *kSwitchKeys[] = {
        L"ToggleSwitchFillOn", L"ToggleSwitchFillOnPointerOver",
        L"ToggleSwitchFillOnPressed", L"ToggleSwitchFillOnDisabled"};
    const std::string *ac = find("accentColor");
    muxm::Brush accent = nullptr;
    if (ac)
      accent = brushOf(*ac);
    auto tintKeys = [&](mux::ResourceDictionary res, const wchar_t *const *keys,
                        size_t count) {
      if (!res)
        return;
      for (size_t i = 0; i < count; i++) {
        auto key = winrt::box_value(keys[i]);
        if (accent)
          res.Insert(key, accent);
        else if (res.HasKey(key))
          res.Remove(key);
      }
    };
    if (n.slider)
      tintKeys(n.slider.Resources(), kSliderKeys,
               sizeof(kSliderKeys) / sizeof(kSliderKeys[0]));
    if (n.check)
      tintKeys(n.check.Resources(), kCheckKeys,
               sizeof(kCheckKeys) / sizeof(kCheckKeys[0]));
    if (n.sw)
      tintKeys(n.sw.Resources(), kSwitchKeys,
               sizeof(kSwitchKeys) / sizeof(kSwitchKeys[0]));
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
  } else if (n.button) {
    double r = 0;
    if (const std::string *br = find("borderRadius"))
      r = pxOf(*br);
    n.button.CornerRadius(mux::CornerRadius{r, r, r, r});
    const std::string *bc = find("borderColor");
    const std::string *bw = find("borderWidth");
    if (bc || bw) {
      double t = bw ? pxOf(*bw, 0) : 1;
      n.button.BorderThickness(Thickness{t, t, t, t});
      auto bb = bc ? brushOf(*bc) : nullptr;
      if (!bb)
        bb = muxm::SolidColorBrush(wu::Color{0, 0, 0, 0});
      n.button.BorderBrush(bb);
      auto res = n.button.Resources();
      res.Insert(winrt::box_value(L"ButtonBorderBrushPointerOver"), bb);
      res.Insert(winrt::box_value(L"ButtonBorderBrushPressed"), bb);
      res.Insert(winrt::box_value(L"ButtonBorderBrushDisabled"), bb);
    } else {
      auto clear = muxm::SolidColorBrush(wu::Color{0, 0, 0, 0});
      n.button.BorderThickness(Thickness{0, 0, 0, 0});
      n.button.BorderBrush(clear);
      auto res = n.button.Resources();
      res.Insert(winrt::box_value(L"ButtonBorderBrushPointerOver"), clear);
      res.Insert(winrt::box_value(L"ButtonBorderBrushPressed"), clear);
      res.Insert(winrt::box_value(L"ButtonBorderBrushDisabled"), clear);
    }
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
  auto availW = (wMode == ELUR_MEASURE_UNDEFINED || w <= 0)
                    ? std::numeric_limits<float>::infinity()
                    : std::ceil(w);
  auto availH = (hMode == ELUR_MEASURE_UNDEFINED || h <= 0)
                    ? std::numeric_limits<float>::infinity()
                    : std::ceil(h);
  if (n.input) {
    // Measure() sobre un TextBox/RichEditBox detached corrompe el
    // estado de WinUIEdit (crash 0x80004005 stowed en el siguiente
    // pase de render — medido en repro mínimo). Se usa el intrínseco
    // del default style: alto 32 por línea, ancho mínimo 120.
    ow = wMode == ELUR_MEASURE_UNDEFINED ? 120 : w;
    float ih = n.inputMinH > 32 ? n.inputMinH : 32;
    oh = hMode == ELUR_MEASURE_UNDEFINED ? ih : h;
    return;
  }
  mux::UIElement probe{nullptr};
  if (n.textBlock)
    probe = n.textBlock;
  else if (n.button) {
    if (n.absorbedTextId != 0) {
      auto ti = nodes_.find(n.absorbedTextId);
      if (ti != nodes_.end() && ti->second.textBlock)
        probe = ti->second.textBlock;
    }
    if (!probe)
      probe = n.button;
  } else if (n.swEl)
    probe = n.swEl;
  else if (n.slider)
    probe = n.slider;
  else if (n.image)
    probe = n.image;
  if (!probe) {
    ow = wMode == ELUR_MEASURE_UNDEFINED ? 0 : w;
    oh = hMode == ELUR_MEASURE_UNDEFINED ? 0 : h;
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
    else if (n.check || n.radio)
      d = Size{20, 20};
    else if (n.input)
      d = Size{120, 32};
    else if (n.button && (!n.textValue.empty() || n.absorbedTextId != 0))
      d = Size{88, 32};
    else if (n.slider)
      d = Size{120, 32};
    else if (n.image)
      d = Size{64, 64};
  }
  ow = wMode == ELUR_MEASURE_EXACTLY ? w : std::min(std::ceil(d.Width), availW);
  oh = hMode == ELUR_MEASURE_EXACTLY ? h : std::min(std::ceil(d.Height), availH);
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
    // ADR-0179: el release que cierra un longPress o un pan disparado
    // no es press — los consume lpFired/panMoved (una sola vez).
    auto consumeGesture = [](WinNode &nn) {
      if (nn.lpFired || nn.panMoved) {
        nn.lpFired = false;
        nn.panMoved = false;
        return true;
      }
      return false;
    };
    if (n.button) {
      if (!n.tokClick.value)
        n.tokClick = n.button.Click(
            [this, id, consumeGesture](auto const &, auto const &) {
              auto i = nodes_.find(id);
              if (i == nodes_.end() || consumeGesture(i->second))
                return;
              if (i->second.events.count("press"))
                emitEvent(i->second, "press", "user", "{}",
                          i->second.events["press"]);
            });
    } else if (n.el) {
      // IsTapEnabled default false en UIElement — sin el flag el Tapped
      // nunca se genera en la ruta de hit (el hit cae en el Border del
      // chrome, no en el host ContentControl).
      if (n.border)
        n.border.IsTapEnabled(true);
      n.el.IsTapEnabled(true);
      n.el.Tapped(
          [this, id, consumeGesture](auto const &,
                                     muxi::TappedRoutedEventArgs const &) {
            auto i = nodes_.find(id);
            if (i == nodes_.end() || consumeGesture(i->second))
              return;
            if (i->second.events.count("press"))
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
    } else if (n.swEl) {
      wireCheckLike(id, n);
    } else if (n.slider) {
      if (!n.tokSlider.value)
        n.tokSlider = n.slider.ValueChanged(
            [this, id](auto const &,
                       muxc::Primitives::RangeBaseValueChangedEventArgs
                           const &e) {
              auto i = nodes_.find(id);
              if (i == nodes_.end() || i->second.suppressSignal)
                return;
              WinNode &nn = i->second;
              const char *ev = nn.events.count("change") ? "change"
                                                          : "input";
              auto eb = nn.events.find(ev);
              if (eb != nn.events.end()) {
                char buf[48];
                snprintf(buf, sizeof(buf), "{\"value\":%.4g}",
                         e.NewValue());
                emitEvent(nn, ev, "user", buf, eb->second);
              }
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
                  std::string("{\"text\":") +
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
  if (event == "focus" || event == "blur") {
    auto fire = [this, id](const char *ev) {
      auto i = nodes_.find(id);
      if (i == nodes_.end())
        return;
      auto eb = i->second.events.find(ev);
      if (eb != i->second.events.end())
        emitEvent(i->second, ev, "user", "{}", eb->second);
    };
    if (event == "focus")
      n.el.GotFocus([fire](auto const &, auto const &) { fire("focus"); });
    else
      n.el.LostFocus([fire](auto const &, auto const &) { fire("blur"); });
    return;
  }
  if (event == "key" && n.el) {
    // Paridad GTK/web (tabindex): el nodo se vuelve enfocable y el
    // PointerPressed le da el foco — sin él el KeyDown nunca llega.
    if (auto ctl = n.el.try_as<muxc::Control>())
      ctl.IsTabStop(true);
    auto grabKeyFocus = [this](mux::UIElement el) {
      // La asignación de foco por puntero del sistema termina tras el
      // release y pisa cualquier Focus previo — el diferido en el
      // release gana la carrera.
      if (auto dq = mud::DispatcherQueue::GetForCurrentThread())
        dq.TryEnqueue(
            mud::DispatcherQueuePriority::Low,
            mud::DispatcherQueueHandler([el]() {
              if (auto ctl = el.try_as<muxc::Control>())
                ctl.Focus(mux::FocusState::Programmatic);
            }));
    };
    muxi::PointerEventHandler onP(
        [this, id, grabKeyFocus](
            auto const &, muxi::PointerRoutedEventArgs const &) {
          auto i = nodes_.find(id);
          if (i != nodes_.end())
            grabKeyFocus(i->second.el);
        });
    n.el.AddHandler(mux::UIElement::PointerReleasedEvent(),
                    winrt::box_value(onP), true);
    n.el.KeyDown(
        [this, id](auto const &, muxi::KeyRoutedEventArgs const &e) {
          emitKeyFor(id, e.Key());
        });
    return;
  }
  if (event == "shortcut") {
    // El reconciler deja el combo canónico en el payload (ADR-0179) —
    // mismo modelo que GTK: registro de ventana + PreviewKeyDown.
    modules::Json p;
    const modules::Json *c =
        modules::jsonParse(payload, p) ? p.get("combo") : nullptr;
    std::string combo = c ? c->asStr() : "";
    if (combo.empty())
      return;
    dropHotkeys(id);
    hotkeys_.push_back({id, combo});
    ensureHotkeyHook();
    return;
  }
  if (event == "hover" && n.el) {
    // GTK: hover = solo la fase enter.
    n.el.PointerEntered(
        [this, id](auto const &, muxi::PointerRoutedEventArgs const &) {
          auto i = nodes_.find(id);
          if (i == nodes_.end())
            return;
          auto eb = i->second.events.find("hover");
          if (eb != i->second.events.end())
            emitEvent(i->second, "hover", "user", "{}", eb->second);
        });
    return;
  }
  if (event == "pointer" && n.el) {
    auto firePt = [this, id](const char *phase, auto const &e) {
      auto i = nodes_.find(id);
      if (i == nodes_.end())
        return;
      auto eb = i->second.events.find("pointer");
      if (eb == i->second.events.end())
        return;
      auto pt = e.GetCurrentPoint(i->second.el).Position();
      char buf[128];
      snprintf(buf, sizeof(buf), "{\"phase\":\"%s\",\"x\":%.1f,\"y\":%.1f}",
               phase, pt.X, pt.Y);
      emitEvent(i->second, "pointer", "user", buf, eb->second);
    };
    n.el.PointerEntered(
        [firePt](auto const &,
                 muxi::PointerRoutedEventArgs const &e) { firePt("enter", e); });
    n.el.PointerMoved(
        [firePt](auto const &,
                 muxi::PointerRoutedEventArgs const &e) { firePt("move", e); });
    n.el.PointerExited(
        [firePt](auto const &,
                 muxi::PointerRoutedEventArgs const &e) { firePt("leave", e); });
    // down/up sobre un Button llega handled: AddHandler los ve igual.
    n.el.AddHandler(
        mux::UIElement::PointerPressedEvent(),
        winrt::box_value(muxi::PointerEventHandler(
            [firePt](auto const &,
                     muxi::PointerRoutedEventArgs const &e) {
              firePt("down", e);
            })),
        true);
    n.el.AddHandler(
        mux::UIElement::PointerReleasedEvent(),
        winrt::box_value(muxi::PointerEventHandler(
            [firePt](auto const &,
                     muxi::PointerRoutedEventArgs const &e) {
              firePt("up", e);
            })),
        true);
    return;
  }
  if (event == "contextMenu" && n.el) {
    n.el.RightTapped(
        [this, id](auto const &,
                   muxi::RightTappedRoutedEventArgs const &e) {
          auto i = nodes_.find(id);
          if (i == nodes_.end())
            return;
          auto eb = i->second.events.find("contextMenu");
          if (eb == i->second.events.end())
            return;
          auto pt = e.GetPosition(i->second.el);
          char buf[64];
          snprintf(buf, sizeof(buf), "{\"x\":%.1f,\"y\":%.1f}", pt.X, pt.Y);
          emitEvent(i->second, "contextMenu", "user", buf, eb->second);
        });
    return;
  }
  if (event == "longPress" && n.el) {
    auto fireLp = [this, id](float x, float y) {
      auto i = nodes_.find(id);
      if (i == nodes_.end())
        return;
      auto eb = i->second.events.find("longPress");
      if (eb == i->second.events.end())
        return;
      char buf[64];
      snprintf(buf, sizeof(buf), "{\"x\":%.1f,\"y\":%.1f}", x, y);
      emitEvent(i->second, "longPress", "user", buf, eb->second);
    };
    // ADR-0179: umbral del SO — Holding cubre touch/pen; el ratón no
    // genera Holding en WinUI3, así que lleva un timer propio
    // (500 ms / cancela a 8 px — el estándar web del ADR). La ruta de
    // hit pasa por el Border: los flags van en los dos niveles.
    if (n.border)
      n.border.IsHoldingEnabled(true);
    n.el.IsHoldingEnabled(true);
    n.el.Holding(
        [this, id, fireLp](auto const &,
                           muxi::HoldingRoutedEventArgs const &e) {
          if (e.HoldingState() != mui::HoldingState::Started)
            return;
          auto i = nodes_.find(id);
          if (i == nodes_.end())
            return;
          i->second.lpFired = true;
          auto pt = e.GetPosition(i->second.el);
          fireLp((float)pt.X, (float)pt.Y);
        });
    // AddHandler(handledEventsToo): Button marca pressed/released
    // handled — con += el timer no vería nunca el ciclo del ratón.
    n.el.AddHandler(
        mux::UIElement::PointerPressedEvent(),
        winrt::box_value(muxi::PointerEventHandler(
            [this, id](auto const &,
                       muxi::PointerRoutedEventArgs const &e) {
              auto i = nodes_.find(id);
              if (i == nodes_.end())
                return;
              WinNode &nn = i->second;
              nn.lpFired = false;
              if (!nn.lpTimer) {
                nn.lpTimer = mux::DispatcherTimer();
                nn.lpTimer.Interval(
                    wf::TimeSpan{std::chrono::milliseconds(500)});
                nn.lpTimer.Tick([this, id](auto const &, auto const &) {
                  auto it = nodes_.find(id);
                  if (it == nodes_.end())
                    return;
                  it->second.lpTimer.Stop();
                  auto eb = it->second.events.find("longPress");
                  if (eb == it->second.events.end())
                    return;
                  it->second.lpFired = true;
                  char buf[64];
                  snprintf(buf, sizeof(buf), "{\"x\":%.1f,\"y\":%.1f}",
                           it->second.lpX, it->second.lpY);
                  emitEvent(it->second, "longPress", "user", buf,
                            eb->second);
                });
              }
              auto pt = e.GetCurrentPoint(nn.el).Position();
              nn.lpX = (float)pt.X;
              nn.lpY = (float)pt.Y;
              nn.lpTimer.Start();
            })),
        true);
    auto cancelLp = [this, id](float mx, float my, bool hard) {
      auto i = nodes_.find(id);
      if (i == nodes_.end() || !i->second.lpTimer)
        return;
      if (hard ||
          std::abs(mx - i->second.lpX) > 8.f ||
          std::abs(my - i->second.lpY) > 8.f)
        i->second.lpTimer.Stop();
    };
    // El gesto reclamado a manipulación con desplazamiento real no es
    // longPress — ManipulationStarted llega ya en el press (Translate
    // activo), así que se cancela por distancia, no por el inicio.
    n.el.ManipulationDelta(
        [this, id, cancelLp](
            auto const &,
            muxi::ManipulationDeltaRoutedEventArgs const &e) {
          auto cum = e.Cumulative().Translation;
          if (std::abs((float)cum.X) > 8.f ||
              std::abs((float)cum.Y) > 8.f)
            cancelLp(0, 0, true);
        });
    n.el.AddHandler(
        mux::UIElement::PointerMovedEvent(),
        winrt::box_value(muxi::PointerEventHandler(
            [this, id, cancelLp](
                auto const &, muxi::PointerRoutedEventArgs const &e) {
              auto i = nodes_.find(id);
              if (i == nodes_.end())
                return;
              auto pt = e.GetCurrentPoint(i->second.el).Position();
              cancelLp((float)pt.X, (float)pt.Y, false);
            })),
        true);
    n.el.AddHandler(
        mux::UIElement::PointerReleasedEvent(),
        winrt::box_value(muxi::PointerEventHandler(
            [this, id, cancelLp](
                auto const &, muxi::PointerRoutedEventArgs const &) {
              cancelLp(0, 0, true);
            })),
        true);
    n.el.PointerExited(
        [this, id, cancelLp](auto const &,
                             muxi::PointerRoutedEventArgs const &) {
          cancelLp(0, 0, true);
        });
    n.el.PointerCaptureLost(
        [this, id, cancelLp](auto const &,
                             muxi::PointerRoutedEventArgs const &) {
          cancelLp(0, 0, true);
        });
    return;
  }
  // El gesture recognizer lo genera el elemento más profundo bajo el
  // puntero (Button captura el contacto y los PointerMoved no llegan
  // al wrapper; ManipulationDelta tampoco burbujea — solo Started/
  // Completed). Pan/pinch escuchan ese elemento, que además necesita
  // los modos reales: System produce Started/Completed con cum=0.
  auto gestureEl = [&n]() -> mux::UIElement {
    if (n.button) return n.button;
    if (n.input) return n.input;
    if (n.swEl) return n.swEl;
    if (n.slider) return n.slider;
    if (n.image) return n.image;
    return n.el;
  };
  if (event == "pan" && n.el) {
    auto ge = gestureEl();
    // Pan por ManipulationDelta en el elemento gestual (ge): el
    // recognizer vive en el control más profundo — los deltas no
    // burbujean al host (Started/Completed sí). Slop 8px como
    // GtkGestureDrag; el reclamo niega longPress (timer) y el press
    // del release (consumeGesture). Payload {x,y} = posición del
    // contacto en coords del elemento, {dx,dy} = traslación
    // acumulada — mismo contrato que GTK.
    ge.ManipulationMode(
        (ge.ManipulationMode() & ~muxi::ManipulationModes::System) |
        muxi::ManipulationModes::TranslateX |
        muxi::ManipulationModes::TranslateY |
        muxi::ManipulationModes::Scale);
    auto emitPan = [this, id](const char *phase, float px, float py,
                              float ox, float oy) {
      auto i = nodes_.find(id);
      if (i == nodes_.end())
        return;
      auto eb = i->second.events.find("pan");
      if (eb == i->second.events.end())
        return;
      char buf[160];
      snprintf(buf, sizeof(buf),
               "{\"phase\":\"%s\",\"x\":%.1f,\"y\":%.1f,"
               "\"dx\":%.1f,\"dy\":%.1f}",
               phase, px, py, ox, oy);
      emitEvent(i->second, "pan", "user", buf, eb->second);
    };
    ge.ManipulationStarted(
        [this, id](auto const &,
                   muxi::ManipulationStartedRoutedEventArgs const &) {
          auto i = nodes_.find(id);
          if (i != nodes_.end())
            i->second.panMoved = false;
        });
    ge.ManipulationDelta(
        [this, id, emitPan](
            auto const &,
            muxi::ManipulationDeltaRoutedEventArgs const &e) {
          auto i = nodes_.find(id);
          if (i == nodes_.end())
            return;
          WinNode &nn = i->second;
          auto cum = e.Cumulative().Translation;
          float ox = (float)cum.X, oy = (float)cum.Y;
          bool first = false;
          if (!nn.panMoved) {
            if (std::hypot(ox, oy) <= 8.f)
              return;
            nn.panMoved = true;
            first = true;
            if (nn.lpTimer)
              nn.lpTimer.Stop();
          }
          auto pos = e.Position();
          emitPan(first ? "start" : "move", (float)pos.X, (float)pos.Y,
                  ox, oy);
        });
    ge.ManipulationCompleted(
        [this, id, emitPan](
            auto const &,
            muxi::ManipulationCompletedRoutedEventArgs const &e) {
          auto i = nodes_.find(id);
          if (i == nodes_.end() || !i->second.panMoved)
            return;
          auto cum = e.Cumulative().Translation;
          auto pos = e.Position();
          emitPan("end", (float)pos.X, (float)pos.Y, (float)cum.X,
                  (float)cum.Y);
        });
    // Ratón: la manipulación de WinUI 3 desktop solo se alimenta de
    // touch/pen — el drag de ratón se mide por PointerMoved con botón
    // (mismo camino que GtkGestureDrag). panMoved queda tras el end:
    // consumeGesture lo usa para negar el press del release.
    ge.AddHandler(
        mux::UIElement::PointerPressedEvent(),
        winrt::box_value(muxi::PointerEventHandler(
            [this, id, ge](auto const &,
                           muxi::PointerRoutedEventArgs const &e) {
              if (e.Pointer().PointerDeviceType() !=
                  mui::PointerDeviceType::Mouse)
                return;
              auto i = nodes_.find(id);
              if (i == nodes_.end())
                return;
              WinNode &nn = i->second;
              nn.panMouseDown = true;
              nn.panMoved = false;
              auto pt = e.GetCurrentPoint(ge).Position();
              nn.panSX = (float)pt.X;
              nn.panSY = (float)pt.Y;
              ge.CapturePointer(e.Pointer());
            })),
        true);
    ge.AddHandler(
        mux::UIElement::PointerMovedEvent(),
        winrt::box_value(muxi::PointerEventHandler(
            [this, id, ge, emitPan](
                auto const &, muxi::PointerRoutedEventArgs const &e) {
              auto i = nodes_.find(id);
              if (i == nodes_.end())
                return;
              WinNode &nn = i->second;
              if (!nn.panMouseDown)
                return;
              auto cp = e.GetCurrentPoint(ge);
              if (!cp.Properties().IsLeftButtonPressed()) {
                nn.panMouseDown = false;
                return;
              }
              auto pt = cp.Position();
              float ox = (float)pt.X - nn.panSX;
              float oy = (float)pt.Y - nn.panSY;
              if (!nn.panMoved) {
                if (std::hypot(ox, oy) <= 8.f)
                  return;
                nn.panMoved = true;
                if (nn.lpTimer)
                  nn.lpTimer.Stop();
                emitPan("start", (float)pt.X, (float)pt.Y, ox, oy);
              } else {
                emitPan("move", (float)pt.X, (float)pt.Y, ox, oy);
              }
            })),
        true);
    auto endMousePan = [this, id, ge, emitPan](
                           muxi::PointerRoutedEventArgs const &e) {
      auto i = nodes_.find(id);
      if (i == nodes_.end() || !i->second.panMouseDown)
        return;
      WinNode &nn = i->second;
      nn.panMouseDown = false;
      if (!nn.panMoved)
        return;
      auto pt = e.GetCurrentPoint(ge).Position();
      emitPan("end", (float)pt.X, (float)pt.Y,
              (float)pt.X - nn.panSX, (float)pt.Y - nn.panSY);
    };
    ge.AddHandler(mux::UIElement::PointerReleasedEvent(),
                  winrt::box_value(muxi::PointerEventHandler(
                      [endMousePan](
                          auto const &,
                          muxi::PointerRoutedEventArgs const &e) {
                        endMousePan(e);
                      })),
                  true);
    ge.AddHandler(mux::UIElement::PointerCaptureLostEvent(),
                  winrt::box_value(muxi::PointerEventHandler(
                      [endMousePan](
                          auto const &,
                          muxi::PointerRoutedEventArgs const &e) {
                        endMousePan(e);
                      })),
                  true);
    return;
  }
  if (event == "pinch" && n.el) {
    // events.ts {scale,focalX,focalY,phase} — ManipulationDelta con
    // modo Scale. El delta dispara con CUALQUIER manipulación (un pan
    // de un dedo también es manipulación): el gesto solo es pinch si
    // hubo 2+ contactos simultáneos — ptrCount los lleva la cuenta.
    auto ge = gestureEl();
    ge.ManipulationMode((ge.ManipulationMode() &
                         ~muxi::ManipulationModes::System) |
                        muxi::ManipulationModes::Scale);
    // AddHandler(handledEventsToo): los controles marcan pressed
    // handled; la cuenta de contactos tiene que verlos igual.
    n.el.AddHandler(
        mux::UIElement::PointerPressedEvent(),
        winrt::box_value(muxi::PointerEventHandler(
            [this, id](auto const &,
                       muxi::PointerRoutedEventArgs const &) {
              auto i = nodes_.find(id);
              if (i != nodes_.end())
                i->second.ptrCount++;
            })),
        true);
    auto dropPtr = [this, id]() {
      auto i = nodes_.find(id);
      if (i != nodes_.end() && i->second.ptrCount > 0)
        i->second.ptrCount--;
    };
    n.el.AddHandler(
        mux::UIElement::PointerReleasedEvent(),
        winrt::box_value(muxi::PointerEventHandler(
            [this, id, dropPtr](
                auto const &, muxi::PointerRoutedEventArgs const &) {
              dropPtr();
            })),
        true);
    n.el.PointerCaptureLost(
        [this, id, dropPtr](auto const &,
                            muxi::PointerRoutedEventArgs const &) {
          dropPtr();
        });
    ge.ManipulationStarted(
        [this, id](auto const &, auto const &) {
          auto i = nodes_.find(id);
          if (i != nodes_.end())
            i->second.pinchActive = false;
        });
    ge.ManipulationDelta(
        [this, id](auto const &,
                   muxi::ManipulationDeltaRoutedEventArgs const &e) {
          auto i = nodes_.find(id);
          if (i == nodes_.end() || i->second.ptrCount < 2)
            return;
          auto eb = i->second.events.find("pinch");
          if (eb == i->second.events.end())
            return;
          auto pos = e.Position();
          char buf[160];
          if (!i->second.pinchActive) {
            i->second.pinchActive = true;
            snprintf(buf, sizeof(buf),
                     "{\"phase\":\"start\",\"scale\":1,\"focalX\":%.1f,"
                     "\"focalY\":%.1f}",
                     (float)pos.X, (float)pos.Y);
            emitEvent(i->second, "pinch", "user", buf, eb->second);
          }
          float sc = (float)e.Delta().Scale;
          if (sc == 1.f || sc != sc)
            return;
          auto cum = e.Cumulative().Scale;
          snprintf(buf, sizeof(buf),
                   "{\"phase\":\"move\",\"scale\":%.3f,"
                   "\"focalX\":%.1f,\"focalY\":%.1f}",
                   (float)cum, (float)pos.X, (float)pos.Y);
          emitEvent(i->second, "pinch", "user", buf, eb->second);
        });
    ge.ManipulationCompleted(
        [this, id](auto const &, auto const &) {
          auto i = nodes_.find(id);
          if (i == nodes_.end() || !i->second.pinchActive)
            return;
          i->second.pinchActive = false;
          auto eb = i->second.events.find("pinch");
          if (eb == i->second.events.end())
            return;
          emitEvent(i->second, "pinch", "user",
                    "{\"phase\":\"end\",\"scale\":1,\"focalX\":0,"
                    "\"focalY\":0}",
                    eb->second);
        });
    return;
  }
  if (event == "select" && n.input) {
    n.input.SelectionChanged(
        [this, id](auto const &, auto const &) {
          auto i = nodes_.find(id);
          if (i == nodes_.end() || i->second.suppressSignal)
            return;
          WinNode &nn = i->second;
          auto eb = nn.events.find("select");
          if (eb == nn.events.end())
            return;
          char buf[64];
          snprintf(buf, sizeof(buf), "{\"start\":%d,\"end\":%d}",
                   nn.input.SelectionStart(),
                   nn.input.SelectionStart() + nn.input.SelectionLength());
          emitEvent(nn, "select", "user", buf, eb->second);
        });
    return;
  }
  if (event == "composition" && n.input) {
    auto fireComp = [this, id](const char *phase) {
      auto i = nodes_.find(id);
      if (i == nodes_.end())
        return;
      WinNode &nn = i->second;
      auto eb = nn.events.find("composition");
      if (eb == nn.events.end())
        return;
      emitEvent(nn, "composition", "user",
                std::string("{\"phase\":\"") + phase + "\",\"text\":" +
                    modules::jsonQuote(winrt::to_string(nn.input.Text())) +
                    "}",
                eb->second);
    };
    n.input.TextCompositionStarted(
        [fireComp](auto const &, auto const &) { fireComp("start"); });
    n.input.TextCompositionChanged(
        [fireComp](auto const &, auto const &) { fireComp("update"); });
    n.input.TextCompositionEnded(
        [fireComp](auto const &, auto const &) { fireComp("end"); });
    return;
  }
  if ((event == "load" || event == "error") && n.image) {
    // Replay ADR-0204: si el bitmap ya resolvió antes del attach, se
    // reemite el resultado (como imgLoaded/imgFailed en GTK).
    if (event == "load" && n.imgLoaded) {
      char buf[96];
      snprintf(buf, sizeof(buf), "{\"width\":%d,\"height\":%d%s}",
               n.imgW, n.imgH,
               n.imgLoadFallback ? ",\"fallback\":true" : "");
      emitEvent(n, "load", "program", buf, n.events["load"]);
    } else if (event == "error" && n.imgFailed) {
      std::string d = "{\"message\":\"image load failed\"";
      if (n.imgFailFallback)
        d += ",\"fallback\":true";
      d += "}";
      emitEvent(n, "error", "program", d, n.events["error"]);
    }
    return;
  }
  if (event == "refresh" && n.scroll) {
    ensureRefresh(n);
    return;
  }
  warnOnce(unknownProps_, "event-pendiente", event + "@" + n.type);
}

void WinApplicator::detachEvent(int id, const std::string &event) {
  auto it = nodes_.find(id);
  if (it != nodes_.end())
    it->second.events.erase(event);
  if (event == "shortcut")
    dropHotkeys(id);
}

void WinApplicator::dropHotkeys(int id) {
  hotkeys_.erase(std::remove_if(hotkeys_.begin(), hotkeys_.end(),
                                [id](const Hotkey &h) { return h.id == id; }),
                 hotkeys_.end());
}

void WinApplicator::ensureHotkeyHook() {
  if (hotkeyHooked_ || !root_)
    return;
  hotkeyHooked_ = true;
  // Capture en el root: PreviewKeyDown se ve antes que el control
  // enfocado — mismo rol que el controller GTK_PHASE_CAPTURE.
  root_.PreviewKeyDown(
      [this](auto const &, muxi::KeyRoutedEventArgs const &e) {
        if (e.KeyStatus().WasKeyDown)
          return; // autorepeat
        std::string combo = comboOf(e.Key());
        if (hotkeys_.empty() || combo.empty())
          return;
        // Si el foco está en un campo de texto solo disparan los
        // combos editing-safe (ctrl/alt/meta, Escape, F1-F24).
        auto focusedObj =
            root_.XamlRoot()
                ? muxi::FocusManager::GetFocusedElement(root_.XamlRoot())
                : nullptr;
        bool editing =
            focusedObj &&
            (focusedObj.try_as<muxc::TextBox>() ||
             focusedObj.try_as<muxc::RichEditBox>() ||
             focusedObj.try_as<muxc::PasswordBox>());
        if (editing && !firesWhileEditing(combo))
          return;
        for (auto h = hotkeys_.rbegin(); h != hotkeys_.rend(); ++h) {
          if (h->combo != combo)
            continue;
          auto it = nodes_.find(h->id);
          if (it == nodes_.end())
            continue;
          auto eb = it->second.events.find("shortcut");
          if (eb == it->second.events.end())
            continue;
          emitEvent(it->second, "shortcut", "user", "{}", eb->second);
          e.Handled(true);
          return;
        }
      });
}

void WinApplicator::ensureStickyScroll(WinNode &n) {
  if (n.stickyScroll || !n.el)
    return;
  // El ancestro scroll se busca por el árbol visual — los nodos no
  // guardan parentId.
  auto fe = n.el.try_as<mux::FrameworkElement>();
  mux::DependencyObject p = fe ? fe.Parent() : nullptr;
  while (p) {
    if (auto sv = p.try_as<muxc::ScrollViewer>()) {
      n.stickyScroll = sv;
      break;
    }
    p = mux::Media::VisualTreeHelper::GetParent(p);
  }
  if (!n.stickyScroll) {
    warnOnce(unknownProps_, "prop-pendiente", "sticky-fuera-de-scroll");
    n.sticky = false;
    return;
  }
  n.tokSticky = n.stickyScroll.ViewChanged(
      [this, id = n.id](auto const &, auto const &) { applySticky(id); });
  applySticky(n.id);
}

void WinApplicator::applySticky(int id) {
  auto it = nodes_.find(id);
  if (it == nodes_.end())
    return;
  WinNode &n = it->second;
  if (!n.sticky || !n.stickyScroll || !n.el)
    return;
  if (!n.stickyBaseValid) {
    // Top de contenido = posición dentro del Content del scroll sin
    // la translation aplicada.
    auto content = n.stickyScroll.Content()
                       .try_as<mux::UIElement>();
    if (!content)
      return;
    auto t = n.el.TransformToVisual(content);
    auto pt = t.TransformPoint(
        winrt::Windows::Foundation::Point(0.f, 0.f));
    n.stickyBaseY = (float)pt.Y - n.stickyShift;
    n.stickyBaseValid = true;
  }
  float off = (float)n.stickyScroll.VerticalOffset();
  float shift = off - (n.stickyBaseY - n.stickyTop);
  // Clamp al containing block (padre visual directo, igual que
  // android): el nodo no puede salir por abajo de su padre.
  float maxShift = 3.4e38f;
  auto pfe = n.el.try_as<mux::FrameworkElement>();
  if (auto canvas = pfe ? pfe.Parent().try_as<muxc::Canvas>()
                        : nullptr) {
    double ph = canvas.Height();
    if (ph == ph && ph > 0)
      maxShift = (float)ph - n.stickyBaseY - n.layH;
  }
  if (shift > maxShift)
    shift = maxShift;
  if (shift < 0 || shift != shift)
    shift = 0;
  if (shift == n.stickyShift)
    return;
  n.stickyShift = shift;
  n.el.Translation(winrt::Windows::Foundation::Numerics::float3(
      0.f, shift, 0.f));
}

void WinApplicator::emitKeyFor(int id,
                               winrt::Windows::System::VirtualKey k) {
  auto i = nodes_.find(id);
  if (i == nodes_.end())
    return;
  auto eb = i->second.events.find("key");
  if (eb == i->second.events.end())
    return;
  std::string name = domKeyName(k);
  if (name.empty())
    return;
  namespace vk = winrt::Windows::System;
  std::string d = "{\"key\":\"" + name + "\"";
  if (modDown(vk::VirtualKey::Control, vk::VirtualKey::LeftControl,
              vk::VirtualKey::RightControl))
    d += ",\"ctrl\":true";
  if (modDown(vk::VirtualKey::Menu, vk::VirtualKey::LeftMenu,
              vk::VirtualKey::RightMenu))
    d += ",\"alt\":true";
  if (modDown(vk::VirtualKey::Shift, vk::VirtualKey::LeftShift,
              vk::VirtualKey::RightShift))
    d += ",\"shift\":true";
  if (modDown(vk::VirtualKey::LeftWindows, vk::VirtualKey::RightWindows,
              vk::VirtualKey::LeftWindows))
    d += ",\"meta\":true";
  emitEvent(i->second, "key", "user", d + "}", eb->second);
}

void WinApplicator::emitEvent(WinNode &n, const char *event,
                              const char *origin,
                              const std::string &dataJson,
                              const EventBind &bind) {
  (void)n;
  dlog("[elur] emit %s handler=%s\n", event, bind.handler.c_str());
  emitHostEvent(cb_, bind, event, origin, dataJson);
}

// AT invoca una acción del peer (select/expand/collapse) → evento
// `action` al JS con fallback `press` — mismo contrato que
// onA11yAction en GTK (ADR-0190).
void WinApplicator::onA11yInvoke(int id, const char *act) {
  auto it = nodes_.find(id);
  if (it == nodes_.end())
    return;
  WinNode &n = it->second;
  std::string data = std::string("{\"action\":\"") + act + "\"}";
  auto eb = n.events.find("action");
  if (eb != n.events.end()) {
    emitEvent(n, "action", "user", data, eb->second);
    return;
  }
  if (auto pb = n.events.find("press"); pb != n.events.end())
    emitEvent(n, "press", "user", "{}", pb->second);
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
    // Contenedor vacío: el peer UIA deriva su BoundingRectangle del
    // sub-árbol visual — un Canvas sin tamaño explícito colapsa a 0
    // y el nodo queda IsOffscreen (inaccesible para el harness). El
    // scroll tiene su propia regla abajo (extent = bbox de hijos).
    if (nd.inner && !nd.scroll && w > 0 && h > 0) {
      nd.inner.Width(w);
      nd.inner.Height(h);
    }
    if (nd.border && w >= 0 && h >= 0) {
      nd.border.Width(w);
      nd.border.Height(h);
    }
    if (nd.button && w >= 0 && h >= 0) {
      nd.button.Width(w);
      nd.button.Height(h);
    }
    if (nd.input && w >= 0 && h >= 0) {
      nd.input.Width(w);
      nd.input.Height(h);
    }
    if (nd.slider && w >= 0 && h >= 0) {
      nd.slider.Width(w);
      nd.slider.Height(h);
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
    if (GetEnvironmentVariableA("ELUR_DEBUG", nullptr, 0) > 1) {
      JSValue js = JS_JSONStringify(ctx, op, JS_UNDEFINED,
                                    JS_UNDEFINED);
      const char *s = JS_ToCString(ctx, js);
      fprintf(stderr, "[op] %s id=%d %s\n", name.c_str(), id,
              s ? s : "");
      dlog("[op] %s id=%d %s\n", name.c_str(), id, s ? s : "");
      if (s)
        JS_FreeCString(ctx, s);
      JS_FreeValue(ctx, js);
    }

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
    } else if (name == "update-semantics") {
      // ADR-0108 — el vocabulario a11y llega en una op dedicada;
      // cada clave se aplica como prop normal (AutomationProperties).
      // Las claves sin equivalente UIA caen en warnOnce.
      auto it = nodes_.find(id);
      if (it != nodes_.end()) {
        JSValue pr = jsGet(ctx, op, "semantics");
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
        // Button absorbe hijos text como label (paridad GTK); si recibe
        // hijos compuestos (p.ej. A2UI Button→Column), materializa un
        // Canvas interno como Content para posicionarlos con Yoga.
        if (pi != nodes_.end() && pi->second.button) {
          if (ci->second.textBlock && !pi->second.inner) {
            pi->second.button.HorizontalContentAlignment(
                mux::HorizontalAlignment::Center);
            pi->second.button.VerticalContentAlignment(
                mux::VerticalAlignment::Center);
            pi->second.button.Content(ci->second.el);
            pi->second.absorbedTextId = childId;
            yoga::absorbIntoButton(childId, parentId);
          } else {
            if (!pi->second.inner) {
              pi->second.inner = muxc::Canvas();
              pi->second.button.HorizontalContentAlignment(
                  mux::HorizontalAlignment::Stretch);
              pi->second.button.VerticalContentAlignment(
                  mux::VerticalAlignment::Stretch);
              pi->second.button.Content(pi->second.inner);
            }
            auto count = pi->second.inner.Children().Size();
            uint32_t idx =
                index < 0 ? count
                          : std::min<uint32_t>((uint32_t)index, count);
            pi->second.inner.Children().InsertAt(idx, ci->second.el);
          }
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
        // Hijo detachado de un shell: la nav-* del mismo batch lo
        // re-inserta como overlay parallax (ADR-0013). WinRT retiene
        // la referencia — su delete-node puede llegar antes de la op.
        auto pi = nodes_.find(parentId);
        if (pi != nodes_.end() && pi->second.absorbedTextId == childId)
          pi->second.absorbedTextId = 0;
        if (pi != nodes_.end() && pi->second.type == "shell") {
          clearDetached();
          detachedEl_ = ci->second.el;
          detX_ = ci->second.layX;
          detY_ = ci->second.layY;
          detW_ = ci->second.layW;
          detH_ = ci->second.layH;
        }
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
    } else if (name == "nav-push" || name == "nav-pop" ||
               name == "nav-replace") {
      navTransition(name, ctx, op);
    } else {
      // list-*/create-platform-view/layout/batch-update —
      // caps ausentes → warn-once honesto, nunca silencio.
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

// ── Transiciones nav-* (paridad linux/web ADR-0013/0165) ──────────
// Modelo: hijo detachado de un `shell` se retiene como overlay; la
// nav-* del mismo batch lo re-inserta (push: debajo de la entrante;
// pop: encima) y un Storyboard con SplineDoubleKeyFrame anima
// Canvas.Left/Top + Opacity + escala — KeySpline es la MISMA
// cubic-bezier que resuelve bezierY en linux (control points directos,
// sin re-solver). El descriptor `def` declara capas incoming/outgoing
// con keyframes {from,to} por prop (x e y en % del shell si vienen
// como cadena "%"; ausentes → no anima esa prop, capa presente con x
// ausente → quieta en su sitio).

static void jsToJson(JSContext *ctx, JSValueConst v, modules::Json &out) {
  out = modules::Json();
  if (JS_IsNull(v) || JS_IsUndefined(v))
    return;
  JSValue js = JS_JSONStringify(ctx, v, JS_UNDEFINED, JS_UNDEFINED);
  if (JS_IsException(js))
    return;
  const char *s = JS_ToCString(ctx, js);
  if (s) {
    modules::Json parsed;
    if (modules::jsonParse(s, parsed))
      out = std::move(parsed);
    JS_FreeCString(ctx, s);
  }
  JS_FreeValue(ctx, js);
}

static double navValW(const modules::Json *v, double span) {
  if (!v)
    return NAN;
  if (v->kind == modules::Json::Num)
    return v->num;
  if (v->kind == modules::Json::Str) {
    const std::string &s = v->str;
    if (!s.empty() && s.back() == '%')
      return strtod(s.substr(0, s.size() - 1).c_str(), nullptr) / 100.0 *
             span;
    return strtod(s.c_str(), nullptr);
  }
  return NAN;
}

struct NavSideW {
  double x0 = NAN, x1 = NAN, y0 = NAN, y1 = NAN;
  double op0 = NAN, op1 = NAN, sc0 = NAN, sc1 = NAN;
};

static NavSideW navSideParseW(const modules::Json *side, double W,
                              double H) {
  NavSideW s;
  if (!side || side->kind != modules::Json::Obj)
    return s;
  const modules::Json *f = side->get("from"), *t = side->get("to");
  if (f && f->kind == modules::Json::Obj) {
    s.x0 = navValW(f->get("x"), W);
    s.y0 = navValW(f->get("y"), H);
    s.sc0 = navValW(f->get("scale"), 1);
    s.op0 = navValW(f->get("opacity"), 1);
  }
  if (t && t->kind == modules::Json::Obj) {
    s.x1 = navValW(t->get("x"), W);
    s.y1 = navValW(t->get("y"), H);
    s.sc1 = navValW(t->get("scale"), 1);
    s.op1 = navValW(t->get("opacity"), 1);
  }
  return s;
}

// easing del descriptor → control points de KeySpline (los nombres
// mapean a las mismas curvas que animEase en linux).
static void navSpline(const std::string &e, double cp[4]) {
  if (e == "linear") { cp[0]=0;   cp[1]=0;   cp[2]=1;   cp[3]=1;   return; }
  if (e == "ease-in") { cp[0]=.42; cp[1]=0;  cp[2]=1;   cp[3]=1;   return; }
  if (e == "ease-in-out") { cp[0]=.42; cp[1]=0; cp[2]=.58; cp[3]=1; return; }
  // ADR-0165 "spring" = cubic-bezier(.34,1.56,.64,1).
  if (e == "spring") { cp[0]=.34; cp[1]=1.56; cp[2]=.64; cp[3]=1; return; }
  if (e == "ease") { cp[0]=.25; cp[1]=.1;  cp[2]=.25; cp[3]=1;   return; }
  if (e.rfind("cubic-bezier(", 0) == 0) {
    double p[4];
    int i = 0;
    const char *s = e.c_str() + 13;
    char *end = nullptr;
    while (i < 4 && (p[i] = strtod(s, &end), end != s)) {
      s = end;
      if (*s == ',' || *s == ' ')
        s++;
      i++;
    }
    if (i == 4) {
      cp[0] = p[0]; cp[1] = p[1]; cp[2] = p[2]; cp[3] = p[3];
      return;
    }
  }
  // ease-out y desconocidos → cubic-bezier(0,0,.58,1).
  cp[0] = 0; cp[1] = 0; cp[2] = .58; cp[3] = 1;
}

namespace muxa_anim = winrt::Microsoft::UI::Xaml::Media::Animation;

void WinApplicator::clearDetached() {
  if (!detachedEl_)
    return;
  detachVisual(detachedEl_);
  detachedEl_ = nullptr;
}

void WinApplicator::navTransition(const std::string &op, JSContext *ctx,
                                  JSValueConst jop) {
  std::string kind = "system";
  int dur = 250;
  bool specHasDur = false;
  modules::Json def;
  JSValue t = jsGet(ctx, jop, "transition");
  if (!JS_IsUndefined(t) && !JS_IsNull(t)) {
    std::string k = jsGetStr(ctx, t, "kind");
    if (!k.empty())
      kind = k;
    JSValue dv = jsGet(ctx, t, "duration");
    if (JS_IsNumber(dv)) {
      JS_ToInt32(ctx, &dur, dv);
      specHasDur = true;
    }
    JS_FreeValue(ctx, dv);
    if (kind == "custom") {
      JSValue dj = jsGet(ctx, t, "def");
      jsToJson(ctx, dj, def);
      JS_FreeValue(ctx, dj);
    }
  }
  JS_FreeValue(ctx, t);
  if (kind == "none") {
    clearDetached();
    return;
  }
  bool hasDef = kind == "custom" && def.kind == modules::Json::Obj;
  if (kind == "custom" && !hasDef)
    warnOnce(unknownOps_, "transition", "custom->system");

  int shellId = -1;
  for (auto &kv : nodes_)
    if (kv.second.type == "shell") {
      shellId = kv.first;
      break;
    }
  muxc::Canvas surface = shellId >= 0 ? surfaceOf(shellId) : nullptr;
  if (!surface) {
    clearDetached();
    return;
  }
  auto kids = surface.Children();
  if (kids.Size() == 0) {
    clearDetached();
    return;
  }
  mux::UIElement incoming = kids.GetAt(kids.Size() - 1);
  if (!incoming ||
      winrt::get_abi(incoming) == winrt::get_abi(detachedEl_)) {
    clearDetached();
    return;
  }
  int inId = -1;
  for (auto &kv : nodes_)
    if (kv.second.el &&
        winrt::get_abi(kv.second.el) == winrt::get_abi(incoming)) {
      inId = kv.first;
      break;
    }
  double finalX = inId >= 0 ? nodes_[inId].layX : 0;
  double W = nodes_[shellId].layW > 0 ? nodes_[shellId].layW
                                      : (vpW_ > 0 ? vpW_ : 390);

  double inFromX = finalX, inToX = finalX;
  mux::UIElement outgoing{nullptr};
  double outFromX = 0, outToX = 0;
  bool fade = false;

  if (op == "nav-replace") {
    fade = true;
    dur = 180;
  } else if (op == "nav-push") {
    inFromX = finalX + W;
    if (detachedEl_) {
      outgoing = detachedEl_;
      detachedEl_ = nullptr;
      // Debajo de la entrante: overlay 0→-30%W parallax.
      muxc::Canvas::SetLeft(outgoing, detX_);
      muxc::Canvas::SetTop(outgoing, detY_);
      if (auto fe = outgoing.try_as<mux::FrameworkElement>()) {
        // Restore: el remove puede preceder al primer relayout —
        // layW/layH quedan a -1 y Width(-1) lanza E_INVALIDARG.
        if (detW_ > 0)
          fe.Width(detW_);
        if (detH_ > 0)
          fe.Height(detH_);
      }
      // Re-insertar un elemento ya en la colección lanza 0x800f1000;
      // FE.Parent puede ser null aunque siga en Children (árbol lógico
      // ≠ visual), así que se quita por IndexOf directo.
      {
        uint32_t oi = 0;
        if (kids.IndexOf(outgoing, oi))
          kids.RemoveAt(oi);
      }
      kids.InsertAt(kids.Size() - 1, outgoing);
      outFromX = detX_;
      outToX = detX_ - 0.30 * W;
    }
  } else { // nav-pop: entrante -30%→0; saliente encima 0→+W.
    inFromX = finalX - 0.30 * W;
    if (detachedEl_) {
      outgoing = detachedEl_;
      detachedEl_ = nullptr;
      muxc::Canvas::SetLeft(outgoing, detX_);
      muxc::Canvas::SetTop(outgoing, detY_);
      if (auto fe = outgoing.try_as<mux::FrameworkElement>()) {
        if (detW_ > 0)
          fe.Width(detW_);
        if (detH_ > 0)
          fe.Height(detH_);
      }
      {
        uint32_t oi = 0;
        if (kids.IndexOf(outgoing, oi))
          kids.RemoveAt(oi);
      }
      kids.Append(outgoing);
      outFromX = detX_;
      outToX = detX_ + W;
    }
  }

  NavSideW in, out;
  double inY0 = NAN, inY1 = NAN, outY0 = NAN, outY1 = NAN;
  if (hasDef) {
    double H = nodes_[shellId].layH > 0 ? nodes_[shellId].layH
                                        : (vpH_ > 0 ? vpH_ : 844);
    const modules::Json *dd = def.get("duration");
    if (!specHasDur && dd && dd->kind == modules::Json::Num)
      dur = (int)dd->num;
    const modules::Json *inDef = def.get("incoming");
    if (inDef && inDef->kind == modules::Json::Obj)
      inFromX = inToX = finalX;
    in = navSideParseW(inDef, W, H);
    if (!std::isnan(in.x0))
      inFromX = in.x0;
    if (!std::isnan(in.x1))
      inToX = in.x1;
    inY0 = in.y0;
    inY1 = std::isnan(in.y1) ? in.y0 : in.y1;
    if (outgoing) {
      const modules::Json *outDef = def.get("outgoing");
      if (outDef && outDef->kind == modules::Json::Obj)
        outFromX = outToX = detX_;
      out = navSideParseW(outDef, W, H);
      if (!std::isnan(out.x0))
        outFromX = out.x0;
      if (!std::isnan(out.x1))
        outToX = out.x1;
      outY0 = out.y0;
      outY1 = std::isnan(out.y1) ? out.y0 : out.y1;
    }
    if (fade) {
      fade = false;
      incoming.Opacity(std::isnan(in.op0) ? 1 : in.op0);
    }
  }

  double cp[4] = {.32, .72, 0, 1}; // system cubic-bezier(.32,.72,0,1)
  const modules::Json *ez = def.get("easing");
  if (ez && ez->kind == modules::Json::Str)
    navSpline(ez->str, cp);
  if (dur <= 0)
    dur = 250;

  auto mkKey = [&](double to) {
    auto ks = muxa_anim::KeySpline();
    ks.ControlPoint1(winrt::Windows::Foundation::Point(
        (float)cp[0], (float)cp[1]));
    ks.ControlPoint2(winrt::Windows::Foundation::Point(
        (float)cp[2], (float)cp[3]));
    auto kf = muxa_anim::SplineDoubleKeyFrame();
    kf.KeySpline(ks);
    kf.Value(to);
    muxa_anim::KeyTime kt;
    kt.TimeSpan = winrt::Windows::Foundation::TimeSpan(
        std::chrono::milliseconds(dur));
    kf.KeyTime(kt);
    return kf;
  };
  // Canvas.Left/Top son "dependent animations" en WinUI: sin el flag
  // el storyboard las descarta en silencio. Opacity/transforms son
  // independientes (no afectan layout) — el flag no les hace daño.
  auto addCh = [&](muxa_anim::Storyboard &sb, mux::DependencyObject target,
                   const wchar_t *path, double to) {
    auto a = muxa_anim::DoubleAnimationUsingKeyFrames();
    a.EnableDependentAnimation(true);
    a.KeyFrames().Append(mkKey(to));
    muxa_anim::Storyboard::SetTarget(a, target);
    muxa_anim::Storyboard::SetTargetProperty(a, path);
    sb.Children().Append(a);
  };
  // Escala: CompositeTransform perezoso (RenderTransformOrigin centro).
  auto scaleCh = [&](muxa_anim::Storyboard &sb, mux::UIElement el,
                     double w, double h, double s0, double s1) {
    if (std::isnan(s0) && std::isnan(s1))
      return;
    auto fe = el.try_as<mux::FrameworkElement>();
    if (!fe)
      return;
    fe.RenderTransformOrigin(
        winrt::Windows::Foundation::Point(0.5f, 0.5f));
    auto tf = mux::Media::CompositeTransform();
    double s = std::isnan(s0) ? 1.0 : s0;
    tf.ScaleX(s);
    tf.ScaleY(s);
    fe.RenderTransform(tf);
    double sv = std::isnan(s1) ? s : s1;
    addCh(sb, el,
          L"(UIElement.RenderTransform).(CompositeTransform.ScaleX)", sv);
    addCh(sb, el,
          L"(UIElement.RenderTransform).(CompositeTransform.ScaleY)", sv);
  };

  // Estado inicial: posición de arranque en el Canvas (los base values
  // los posee la animación — un relayout no pelea con el storyboard).
  muxa_anim::Storyboard sb;
  if (fade) {
    incoming.Opacity(0);
    addCh(sb, incoming, L"(UIElement.Opacity)", 1);
  } else {
    muxc::Canvas::SetLeft(incoming, inFromX);
    if (!std::isnan(inY0))
      muxc::Canvas::SetTop(incoming, inY0);
    addCh(sb, incoming, L"(Canvas.Left)", inToX);
    if (!std::isnan(inY0) || !std::isnan(inY1))
      addCh(sb, incoming, L"(Canvas.Top)",
            std::isnan(inY1) ? inY0 : inY1);
    if (!std::isnan(in.op0) || !std::isnan(in.op1)) {
      if (!std::isnan(in.op0))
        incoming.Opacity(in.op0);
      addCh(sb, incoming, L"(UIElement.Opacity)",
            std::isnan(in.op1) ? in.op0 : in.op1);
    }
    scaleCh(sb, incoming, W,
            nodes_[shellId].layH > 0 ? nodes_[shellId].layH : vpH_,
            in.sc0, in.sc1);
  }
  if (outgoing) {
    addCh(sb, outgoing, L"(Canvas.Left)", outToX);
    if (!std::isnan(outY0) || !std::isnan(outY1)) {
      if (!std::isnan(outY0))
        muxc::Canvas::SetTop(outgoing, outY0);
      addCh(sb, outgoing, L"(Canvas.Top)",
            std::isnan(outY1) ? outY0 : outY1);
    }
    if (!std::isnan(out.op0) || !std::isnan(out.op1)) {
      if (!std::isnan(out.op0))
        outgoing.Opacity(out.op0);
      addCh(sb, outgoing, L"(UIElement.Opacity)",
            std::isnan(out.op1) ? out.op0 : out.op1);
    }
    scaleCh(sb, outgoing, W,
            nodes_[shellId].layH > 0 ? nodes_[shellId].layH : vpH_,
            out.sc0, out.sc1);
  }

  mux::UIElement outCap = outgoing;
  sb.Completed([this, outCap, surface](
                   winrt::Windows::Foundation::IInspectable const &,
                   winrt::Windows::Foundation::IInspectable const &) {
    if (outCap) {
      // La saliente sale de la superficie — el píxel muere aquí
      // (su delete-node ya pudo haber llegado).
      auto ch = surface.Children();
      uint32_t idx = 0;
      if (ch.IndexOf(outCap, idx))
        ch.RemoveAt(idx);
    }
  });
  sb.Begin();
}

// ── Ciclo de vida ──────────────────────────────────────────────────

void WinApplicator::init(const muxc::Canvas &root, const HostOptions &opts,
                         HostCallbacks cb) {
  root_ = root;
  root.AddHandler(mux::UIElement::KeyDownEvent(),
                  winrt::box_value(muxi::KeyEventHandler(
                      [this](auto const &,
                         muxi::KeyRoutedEventArgs const &e) {
                        // XAML islands: el foco de entrada queda en la
                        // raíz aunque el foco lógico esté en el nodo —
                        // la tecla burbujea desde root_. Si el foco
                        // lógico está en un nodo con `key`, emitimos
                        // por él (misma semántica que GTK/web).
                        if (auto xr = root_.XamlRoot()) {
                          auto fe = muxi::FocusManager::
                              GetFocusedElement(xr)
                                  .try_as<mux::UIElement>();
                          // Si el origen es fe o un descendiente, el
                          // bubble ya pasó por su KeyDown → no duplicar.
                          auto os = e.OriginalSource()
                                        .try_as<mux::UIElement>();
                          bool covered = false;
                          for (auto anc = os; anc;) {
                            if (anc == fe) {
                              covered = true;
                              break;
                            }
                            anc = muxm::VisualTreeHelper::GetParent(anc)
                                      .try_as<mux::UIElement>();
                          }
                          if (fe && !covered) {
                            for (auto &kv : nodes_) {
                              if (kv.second.el == fe &&
                                  kv.second.events.count("key")) {
                                emitKeyFor(kv.first, e.Key());
                                break;
                              }
                            }
                          }
                        }
                      })),
                  true);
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
