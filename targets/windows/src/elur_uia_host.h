// elur_uia_host.h — AutomationPeer por nodo (ADR-0220): `selected`,
// `expanded`, `valueText` y las acciones derivadas de `expanded` no
// tienen attached-prop UIA — un peer propio es el único canal nativo
// (paridad GTK org.a11y.atspi.Action/State y Android AccessibilityNodeInfo).
//
// Modelo: todo nodo lleva `ElurHost` (ContentControl) como `el` externo
// y el control real dentro — el peer se materializa una vez por host y
// lee el estado desde `ElurA11y` (el applicator lo muta sin rehacer el
// árbol UIA). UIA no tiene patrón provider para acciones con nombre —
// `actions` sigue `no` honesto; las acciones derivadas de `expanded`
// sí entran por Expand()/Collapse() → evento `action` (mismo contrato
// que onA11yAction en GTK).
#pragma once

#include <functional>
#include <memory>
#include <string>
// commdlg.h/winuser.h (vía windows.h) definen FindText→FindTextW y
// GetClassName→GetClassNameW: los headers UIA generados declaran métodos
// con esos nombres — se desactivan durante su procesado y se restauran.
#pragma push_macro("FindText")
#pragma push_macro("GetClassName")
#undef FindText
#undef GetClassName
#include <winrt/Microsoft.UI.Xaml.Automation.Provider.h>
#include <winrt/Microsoft.UI.Xaml.Automation.Peers.h>
#include <winrt/Microsoft.UI.Xaml.Automation.h>
#pragma pop_macro("FindText")
#pragma pop_macro("GetClassName")
#include <winrt/Microsoft.UI.Xaml.Controls.h>
#include <winrt/Microsoft.UI.Xaml.h>
#include <winrt/Windows.Foundation.Collections.h>
#include <winrt/Windows.Foundation.h>

namespace elur {

namespace mux = winrt::Microsoft::UI::Xaml;
namespace muxc = winrt::Microsoft::UI::Xaml::Controls;
namespace muxa = winrt::Microsoft::UI::Xaml::Automation;
namespace muxap = winrt::Microsoft::UI::Xaml::Automation::Peers;
namespace muxprov = winrt::Microsoft::UI::Xaml::Automation::Provider;

// Estado a11y mutable por nodo — hasX marca "prop declarada" (el peer
// solo expone el patrón si el nodo lo declaró, como android/linux).
struct ElurA11y {
  bool hasSel = false, sel = false;
  bool hasExp = false, exp = false;
  bool hasVal = false;
  // `accessible=false` — el host sale de ControlView (Raw) y el peer
  // corta el subárbol (paridad GTK accessible-role=NONE).
  bool hidden = false;
  winrt::hstring valueText{};
  // AT invoca una acción derivada → emitEvent action {action:"<id>"}.
  std::function<void(const char *)> invoke;
};

struct ElurPeer : muxap::FrameworkElementAutomationPeerT<
                      ElurPeer, muxprov::ISelectionItemProvider,
                      muxprov::IExpandCollapseProvider,
                      muxprov::IValueProvider> {
  ElurPeer(mux::FrameworkElement const &owner,
           std::shared_ptr<ElurA11y> const &st)
      : FrameworkElementAutomationPeerT(owner), st_(st) {}

  winrt::Windows::Foundation::IInspectable
  GetPatternCore(muxap::PatternInterface const &pi) {
    if (pi == muxap::PatternInterface::SelectionItem && st_->hasSel)
      return *this;
    if (pi == muxap::PatternInterface::ExpandCollapse && st_->hasExp)
      return *this;
    if (pi == muxap::PatternInterface::Value && st_->hasVal)
      return *this;
    return muxap::IAutomationPeerOverridesT<ElurPeer>::GetPatternCore(pi);
  }

  // ISelectionItemProvider — estado + invocación `select`/`deselect`
  // hacia el evento `action` (paridad GTK: AT selecciona → action).
  bool IsSelected() { return st_->hasSel && st_->sel; }
  muxprov::IRawElementProviderSimple SelectionContainer() {
    return nullptr;
  }
  void Select() { fire("select"); }
  void AddToSelection() { fire("select"); }
  void RemoveFromSelection() { fire("deselect"); }

  // IExpandCollapseProvider — expand/collapse son las acciones que
  // `expanded` deriva en linux/android (ADR-0190).
  muxa::ExpandCollapseState ExpandCollapseState() {
    return st_->exp ? muxa::ExpandCollapseState::Expanded
                    : muxa::ExpandCollapseState::Collapsed;
  }
  void Expand() { fire("expand"); }
  void Collapse() { fire("collapse"); }

  // IValueProvider — valueText de solo lectura.
  winrt::hstring Value() { return st_->hasVal ? st_->valueText : L""; }
  bool IsReadOnly() { return true; }
  void SetValue(winrt::hstring const &) {}

  // `accessible=false` corta el subárbol: el host ya salió por
  // AccessibilityView=Raw y aquí se podan sus hijos (los descendientes
  // conservan su propia vista — sin poda seguirían en ControlView).
  winrt::Windows::Foundation::Collections::IVector<muxap::AutomationPeer>
  GetChildrenCore() {
    if (st_->hidden)
      return winrt::single_threaded_vector<muxap::AutomationPeer>();
    return muxap::IAutomationPeerOverridesT<ElurPeer>::GetChildrenCore();
  }

private:
  std::shared_ptr<ElurA11y> st_;
  void fire(const char *act) {
    if (st_->invoke)
      st_->invoke(act);
  }
};

// Wrapper transparente del nodo — lleva el peer; el control real (o el
// Border de chrome) va como Content. ContentControlT es derivable sin
// IDL; los controles concretos (Button/TextBox/…) son sealed.
struct ElurHost : muxc::ContentControlT<ElurHost> {
  ElurHost() = default;
  std::shared_ptr<ElurA11y> a11y{std::make_shared<ElurA11y>()};
  muxap::AutomationPeer OnCreateAutomationPeer() {
    return winrt::make<ElurPeer>(*this, a11y);
  }
};

} // namespace elur
