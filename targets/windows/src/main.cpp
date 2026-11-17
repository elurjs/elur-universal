// main.cpp — host Elur para Windows (WinUI 3 + QuickJS-ng in-process).
// ADR-0220. UNVERIFIED: se compila y verifica en la VM (Windows 11 x64).
//
// Uso (mismo contrato que elur-linux):
//   elur-windows --dir generated [--app elurApp.js] [--signals elurSignals.js]
//                [--title T] [--width W] [--height H] [--now MS] [--trace]
//
// El proceso: parsea args → crea contexto QuickJS → registra ElurBridge
// (hostAbi) + módulos nativos (http/WinHTTP, crypto/BCrypt, ui, state) →
// evalúa el bundle → WinUI Application/Window con el árbol que el
// aplicador materializa desde la display list.

#include <windows.h>
#include <shellapi.h>
#include <winrt/base.h>
#include <winrt/Microsoft.UI.Xaml.h>
#include <winrt/Microsoft.UI.Xaml.Controls.h>
#include <string>
#include <vector>
#include <fstream>

namespace ux = winrt::Microsoft::UI::Xaml;
namespace uxc = winrt::Microsoft::UI::Xaml::Controls;

struct Args {
    std::wstring dir = L"generated";
    std::wstring app = L"elurApp.js";
    std::wstring signals = L"elurSignals.js";
    std::wstring title = L"Elur";
    int width = 420;
    int height = 840;
    bool trace = false;
};

static Args parseArgs(int argc, wchar_t** argv) {
    Args a;
    for (int i = 1; i < argc; ++i) {
        std::wstring k = argv[i];
        auto next = [&]() { return i + 1 < argc ? argv[++i] : L""; };
        if (k == L"--dir") a.dir = next();
        else if (k == L"--app") a.app = next();
        else if (k == L"--signals") a.signals = next();
        else if (k == L"--title") a.title = next();
        else if (k == L"--width") a.width = _wtoi(next());
        else if (k == L"--height") a.height = _wtoi(next());
        else if (k == L"--trace") a.trace = true;
    }
    return a;
}

static std::string readText(const std::wstring& path) {
    std::ifstream f(path, std::ios::binary);
    return { std::istreambuf_iterator<char>(f),
             std::istreambuf_iterator<char>() };
}

class ElurApp : public ux::ApplicationT<ElurApp> {
public:
    void OnLaunched(ux::LaunchActivatedEventArgs const&) {
        window_ = ux::Window();
        // TODO(ADR-0220): el contenido raíz lo materializa el aplicador
        // (elur_win_applicator.cpp) desde la display list del reconciler.
        // M0: ventana vacía + runtime QuickJS evaluando el bundle.
        root_ = uxc::StackPanel();
        window_.Content(root_);
        window_.Activate();
    }
    void setTitle(const std::wstring& t) { window_.Title(t); }
    uxc::StackPanel root() const { return root_; }
private:
    ux::Window window_{ nullptr };
    uxc::StackPanel root_{ nullptr };
};

int WINAPI wWinMain(HINSTANCE, HINSTANCE, PWSTR, int) {
    winrt::init_apartment(winrt::apartment_type::single_threaded);
    int argc = 0;
    LPWSTR* argv = CommandLineToArgvW(GetCommandLineW(), &argc);
    Args args = parseArgs(argc, argv);

    // TODO: quickjs-ng — JS_NewRuntime/Context, registrar ElurBridge +
    // módulos, eval(readText(dir + L"\\" + signals)),
    // eval(readText(dir + L"\\" + app)). La evaluación corre en el hilo
    // UI (thread model S, ADR-0187 — mismo default que Linux).
    (void)readText;

    ux::Application::Start([](auto&&) {
        ::winrt::make<ElurApp>();
    });
    return 0;
}
