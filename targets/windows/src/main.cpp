// main.cpp — host Elur para Windows (WinUI 3 + QuickJS-ng in-process).
// ADR-0220. UNVERIFIED: se compila y verifica en la VM (Windows 11 x64).
//
// Uso (mismo contrato que elur-linux):
//   elur-windows --dir generated [--app elurApp.js] [--signals elurSignals.js]
//                [--title T] [--width W] [--height H] [--now MS] [--trace]
//                [--rtl] [--deeplink URL]
//
// El proceso: parsea args → WinUI Application/Window con un Canvas raíz
// → hostInit crea QuickJS + ElurBridge + módulos + aplicador → evalúa
// signals y app. El runtime vive en el hilo UI (perfil S, ADR-0187 —
// mismo default que Linux); las respuestas http cruzan por
// DispatcherQueue.

#include "elur_host_win.h"
#include "elur_win_applicator.h"

#include <winrt/Windows.Foundation.Collections.h>
#include <MddBootstrap.h>
#include <roerrorapi.h>
#include <restrictederrorinfo.h>
#include <cstdarg>
#include <shellapi.h>
#include <string>
#include <windows.h>
#include <microsoft.ui.xaml.window.h>
#include <winrt/Microsoft.UI.Windowing.h>
#include <winrt/Microsoft.UI.Xaml.Controls.h>
#include <winrt/Microsoft.UI.Xaml.Markup.h>
#include <winrt/Microsoft.UI.Xaml.XamlTypeInfo.h>
#include <winrt/Microsoft.UI.Xaml.h>
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.UI.Xaml.Interop.h>
#include <winrt/base.h>

namespace ux = winrt::Microsoft::UI::Xaml;
namespace uxc = winrt::Microsoft::UI::Xaml::Controls;

// Diagnóstico de bring-up (temporal): log a <exe>\..\elur-run.log —
// en sesión 0 / scheduled task no hay consola que leer. Con identidad
// de paquete el dir del exe (WindowsApps) es de solo lectura: %TEMP%.
void dlog(const char *fmt, ...) {
  wchar_t exe[MAX_PATH];
  GetModuleFileNameW(nullptr, exe, MAX_PATH);
  std::wstring p = exe;
  p = p.substr(0, p.find_last_of(L"\\/") + 1) + L"elur-run.log";
  FILE *f = _wfopen(p.c_str(), L"a");
  if (!f) {
    wchar_t tmp[MAX_PATH];
    GetTempPathW(MAX_PATH, tmp);
    f = _wfopen((std::wstring(tmp) + L"elur-run.log").c_str(), L"a");
  }
  if (f) {
    va_list ap;
    va_start(ap, fmt);
    vfprintf(f, fmt, ap);
    va_end(ap);
    fclose(f);
  }
}
static void dlogH(const char *where, winrt::hresult_error const &e) {
  dlog("[elur] %s: hr=0x%08x %ls\n", where, (unsigned)e.code().value,
       e.message().c_str());
}

struct Args {
  std::string dir = "generated";
  std::string app = "elurApp.js";
  std::string signals = "elurSignals.js";
  std::string title = "Elur";
  std::string deeplink;
  std::string shot;
  int width = 390;
  int height = 844;
  double now = -1;
  bool trace = false;
  bool rtl = false;
};

static Args g_args;
static uint64_t g_hwnd = 0;

static std::string u8(const std::wstring &w) {
  int n = WideCharToMultiByte(CP_UTF8, 0, w.c_str(), (int)w.size(),
                            nullptr, 0, nullptr, nullptr);
  std::string s((size_t)n, '\0');
  WideCharToMultiByte(CP_UTF8, 0, w.c_str(), (int)w.size(), s.data(), n,
                    nullptr, nullptr);
  return s;
}

static Args parseArgs(int argc, wchar_t **argv) {
  Args a;
  for (int i = 1; i < argc; ++i) {
    std::wstring k = argv[i];
    auto next = [&]() { return i + 1 < argc ? u8(argv[++i]) : ""; };
    if (k == L"--dir") a.dir = next();
    else if (k == L"--app") a.app = next();
    else if (k == L"--signals") a.signals = next();
    else if (k == L"--title") a.title = next();
    else if (k == L"--deeplink") a.deeplink = next();
    else if (k == L"--shot") a.shot = next();
    else if (k == L"--width") a.width = atoi(next().c_str());
    else if (k == L"--height") a.height = atoi(next().c_str());
    else if (k == L"--now") a.now = atof(next().c_str());
    else if (k == L"--trace") a.trace = true;
    else if (k == L"--rtl") a.rtl = true;
  }
  return a;
}

// Apps code-only: el Application debe implementar IXamlMetadataProvider
// (parámetro de template de ApplicationT) o XamlControlsResources y los
// templates de controles no resuelven — sin él la familia de edición
// muere con E_FAIL en el pase de render (ADR-0220). El merge va en
// OnLaunched: en el ctor el host Xaml aún no está listo (0x8000ffff).
class ElurApp
    : public ux::ApplicationT<ElurApp, ux::Markup::IXamlMetadataProvider> {
public:
  ux::Markup::IXamlType GetXamlType(
      winrt::Windows::UI::Xaml::Interop::TypeName const &type) {
    return provider().GetXamlType(type);
  }
  ux::Markup::IXamlType GetXamlType(winrt::hstring const &fullName) {
    return provider().GetXamlType(fullName);
  }
  winrt::com_array<ux::Markup::XmlnsDefinition> GetXmlnsDefinitions() {
    return provider().GetXmlnsDefinitions();
  }

  ElurApp() {
    dlog("[elur] ElurApp ctor\n");
    // Diagnóstico: las excepciones stowed (0xC000027B) solo exponen el
    // hresult real a través de este evento.
    UnhandledException(
        [](winrt::Windows::Foundation::IInspectable const &,
           ux::UnhandledExceptionEventArgs const &e) {
          dlog("[elur] unhandled hr=0x%08x %ls\n",
               (unsigned)e.Exception(), e.Message().c_str());
          IRestrictedErrorInfo *ri = nullptr;
          if (SUCCEEDED(GetRestrictedErrorInfo(&ri)) && ri) {
            BSTR desc = nullptr, res = nullptr;
            HRESULT cap = S_OK;
            ri->GetErrorDetails(&desc, &cap, &res, nullptr);
            dlog("[elur] restricted desc=%ls res=%ls caphr=0x%08x\n",
                 desc ? desc : L"", res ? res : L"", (unsigned)cap);
            SysFreeString(desc);
            SysFreeString(res);
            ri->Release();
          }
        });
  }
  void OnLaunched(ux::LaunchActivatedEventArgs const &) {
    dlog("[elur] OnLaunched enter\n");
    try {
      ux::XamlTypeInfo::XamlControlsXamlMetaDataProvider::Initialize();
      dlog("[elur] xamltypeinfo init ok\n");
    } catch (winrt::hresult_error const &e) {
      dlogH("xamltypeinfo init", e);
    }
    try {
      Resources().MergedDictionaries().Append(uxc::XamlControlsResources());
      dlog("[elur] resources merged\n");
    } catch (winrt::hresult_error const &e) {
      dlogH("resources merge", e);
    }
    try {
      window_ = ux::Window();
      dlog("[elur] window ok\n");
      // Canvas raíz = GtkFixed equivalente — el aplicador posiciona
      // los hijos con los rects que emite el mirror Yoga.
      root_ = uxc::Canvas();
      dlog("[elur] canvas ok\n");
      window_.Content(root_);
      window_.Title(winrt::to_hstring(g_args.title));
      dlog("[elur] content+title ok\n");
      window_.Activate();
      window_.Closed(
          [](auto const &, auto const &) { elur::hostShutdown(); });
      dlog("[elur] window activated\n");
      // Resize tras Activate (ResizeClient sobre ventana no activada
      // puede stowear en Xaml — bisect M1).
      try {
        if (auto aw = window_.AppWindow()) {
          aw.Changed(
              [](winrt::Microsoft::UI::Windowing::AppWindow const &w,
                 auto const &) {
                auto s = w.ClientSize();
                if (s.Width > 0 && s.Height > 0)
                  elur::g_winapp.setViewport(s.Width, s.Height);
              });
          aw.ResizeClient({g_args.width, g_args.height});
        }
      } catch (winrt::hresult_error const &e) {
        dlogH("AppWindow", e);
      }
      dlog("[elur] appwindow ok\n");
      try {
        HWND hwnd = nullptr;
        winrt::check_hresult(
            window_.as<IWindowNative>()->get_WindowHandle(&hwnd));
        g_hwnd = (uint64_t)hwnd;
        dlog("[elur] hwnd ok\n");
      } catch (winrt::hresult_error const &e) {
        dlogH("hwnd", e);
      }
    } catch (winrt::hresult_error const &e) {
      dlogH("OnLaunched", e);
      throw;
    } catch (std::exception const &e) {
      dlog("[elur] OnLaunched std: %s\n", e.what());
      throw;
    } catch (...) {
      dlog("[elur] OnLaunched unknown\n");
      throw;
    }

    elur::HostOptions opts;
    opts.bundleDir = g_args.dir;
    opts.signals = g_args.signals;
    opts.app = g_args.app;
    opts.width = g_args.width;
    opts.height = g_args.height;
    opts.title = g_args.title;
    opts.debugNow = g_args.now;
    opts.trace = g_args.trace;
    opts.rtl = g_args.rtl;
    opts.deeplink = g_args.deeplink;
    opts.shot = g_args.shot;
    opts.hwnd = g_hwnd;
    dlog("[elur] hostInit...\n");
    try {
      if (!elur::hostInit(root_, opts))
        dlog("[elur] hostInit devolvió false\n");
      else
        dlog("[elur] hostInit ok\n");
    } catch (winrt::hresult_error const &e) {
      dlogH("hostInit", e);
      throw;
    } catch (std::exception const &e) {
      dlog("[elur] hostInit std: %s\n", e.what());
      throw;
    }
  }

private:
  ux::XamlTypeInfo::XamlControlsXamlMetaDataProvider const &provider() {
    // Lazy: construirlo en el ctor cae en el mismo host-no-listo que el
    // merge de recursos (0x8000ffff).
    if (!provider_)
      provider_ = ux::XamlTypeInfo::XamlControlsXamlMetaDataProvider();
    return provider_;
  }
  ux::XamlTypeInfo::XamlControlsXamlMetaDataProvider provider_{nullptr};
  ux::Window window_{nullptr};
  uxc::Canvas root_{nullptr};
};

int WINAPI wWinMain(HINSTANCE, HINSTANCE, PWSTR, int);

// SubSystem Console durante el bring-up: el linker exige main.
int main() {
  return wWinMain(GetModuleHandleW(nullptr), nullptr, nullptr, 0);
}

int WINAPI wWinMain(HINSTANCE, HINSTANCE, PWSTR, int) {
  // Unpackaged: adjuntar el framework WASDK instalado al grafo de
  // paquete del proceso (bootstrapper API) — resolución de recursos
  // ms-appx y licencias del runtime. S_OK = framework en el grafo;
  // el build sigue funcionando si falla (log honesto).
  static bool booted = false;
  {
    // Solo tiene sentido sin identidad de paquete — con identidad el
    // framework ya entra por la PackageDependency del manifest.
    UINT32 blen = 0;
    bool hasIdentity =
        GetCurrentPackageId(&blen, nullptr) == ERROR_INSUFFICIENT_BUFFER;
    if (!hasIdentity) {
      PACKAGE_VERSION minV{};
      minV.Major = 2;
      HRESULT hrBoot = MddBootstrapInitialize2(
          0x00020000, nullptr, minV,
          MddBootstrapInitializeOptions_None);
      booted = SUCCEEDED(hrBoot);
      dlog("[elur] bootstrap hr=0x%08x\n", (unsigned)hrBoot);
    } else
      dlog("[elur] bootstrap skip (package identity)\n");
  }
  winrt::init_apartment(winrt::apartment_type::single_threaded);
  int argc = 0;
  LPWSTR *argv = CommandLineToArgvW(GetCommandLineW(), &argc);
  g_args = parseArgs(argc, argv);
  // --dir relativo se resuelve contra el dir del exe, no el CWD:
  // en app empaquetada el CWD es System32.
  if (!g_args.dir.empty() && g_args.dir[1] != ':' &&
      g_args.dir[0] != '/' && g_args.dir[0] != '\\') {
    wchar_t exe[MAX_PATH];
    GetModuleFileNameW(nullptr, exe, MAX_PATH);
    std::wstring wexe = exe;
    g_args.dir = u8(
        wexe.substr(0, wexe.find_last_of(L"\\/") + 1) +
        std::wstring(g_args.dir.begin(), g_args.dir.end()));
  }
  dlog("[elur] start dir=%s app=%s\n", g_args.dir.c_str(),
       g_args.app.c_str());

  try {
    ux::Application::Start(
        [](auto &&) { winrt::make<ElurApp>(); });
  } catch (winrt::hresult_error const &e) {
    dlogH("Application::Start", e);
    return 1;
  } catch (std::exception const &e) {
    dlog("[elur] Application::Start std: %s\n", e.what());
    return 1;
  }
  dlog("[elur] Application::Start returned\n");
  if (booted)
    MddBootstrapShutdown();
  return 0;
}
