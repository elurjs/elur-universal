// elur_modules.h — ABI de módulos nativos en el host Linux (port de
// ModuleRegistry.kt Android, ADR-0076 §11 / ADR-0093).
//
//   JS → host:   ElurBridge.callCommand(callId, module, command, argsJson)
//   host → JS:   __elur_module_result  {callId,ok,data|error}
//                __elur_module_event   {module,event,sessionId,data}
//
// module="__elur_module_ctl" es el canal reservado — handshake /
// subscribe / unsubscribe / release-all lo atiende el registry,
// nunca un módulo. `permission.request {id}` es comando estándar
// atendido contra `module.permissions` (spec §10.2).
//
// Un módulo responde exactamente una vez por callId — síncrono o
// desde un callback GLib/D-Bus (single-thread: el reply capturado
// es seguro de guardar).
#pragma once

#include <functional>
#include <memory>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <vector>

// Platform views Windows: FrameworkElement opaco (M1 declara ninguna).

namespace elur::modules {

// ── JSON mínimo (args de comandos + replies) ───────────────────────
// Solo lo que el wire usa: object/array/string/number/bool/null.
// Engine-agnostic — los bindings no tocan JSValue.

struct Json {
  enum Kind { Null, Bool, Num, Str, Arr, Obj } kind = Null;
  bool b = false;
  double num = 0;
  std::string str;
  std::vector<Json> arr;
  std::unordered_map<std::string, Json> obj;

  const Json *get(const std::string &k) const {
    auto i = obj.find(k);
    return i == obj.end() ? nullptr : &i->second;
  }
  std::string asStr(const std::string &def = "") const {
    return kind == Str ? str : kind == Num ? std::to_string(num) : def;
  }
};

// Devuelve false si no parsea — el caller responde `internal`.
bool jsonParse(const std::string &s, Json &out);
std::string jsonEscape(const std::string &s); // → "…\"…\"…" con comillas
std::string jsonQuote(const std::string &s);

// ── Módulo / event source ──────────────────────────────────────────

using Reply = std::function<void(bool ok, const std::string &json)>;
// Emit: evento del módulo → __elur_module_event (gated por
// suscripción viva en el epoch actual).
using Emit =
    std::function<void(const std::string &event, const std::string &dataJson)>;

class ElurModule {
public:
  virtual ~ElurModule() = default;
  virtual std::string name() const = 0;
  virtual void onCommand(int callId, const std::string &command,
                         const std::string &argsJson, Reply reply) = 0;
  virtual void onCancel(int callId) { (void)callId; }
  // Cierre de epoch (§7.4.3): liberar todos los handles — lo llama el
  // handshake que abre sesión nueva y el ctl "release-all".
  virtual void onSessionEnd() {}
  // Permisos declarados: id → nombre plataforma. El registry atiende
  // permission.request contra este mapa (spec §10.2).
  virtual const std::unordered_map<std::string, std::string> &
  permissions() const {
    static const std::unordered_map<std::string, std::string> empty;
    return empty;
  }
};

class ElurEventSource {
public:
  virtual ~ElurEventSource() = default;
  virtual void attachEmit(Emit emit) = 0;
  virtual void onEventSubscription(const std::string &event, bool active) {
    (void)event;
    (void)active;
  }
};

// ── Platform views (ADR-0181, port de ElurPlatformViewSource.kt) ────
// El módulo declara factories view → FrameworkElement (void* opaco). El emit lleva el id
// del nodo; si (id,event) no tiene attach-event vivo el emit se
// descarta — mismo gate de suscriptor que pvHandlers en Android.
// Una vista no declarada por el módulo no se crea por este carril.

using PvEmit =
    std::function<void(int nodeId, const char *event, const char *dataJson)>;
using PvFactory = std::function<void *(int nodeId, PvEmit emit)>;

class ElurPlatformViewSource {
public:
  virtual ~ElurPlatformViewSource() = default;
  virtual const std::unordered_map<std::string, PvFactory> &
  platformViews() const = 0;
};

// ── Registry ───────────────────────────────────────────────────────

class ModuleRegistry {
public:
  // postFn: hacia JS — (handlerName, payloadJson). El host inyecta
  // hostCallHandlerStr.
  explicit ModuleRegistry(
      std::function<void(const char *, const char *)> postFn)
      : post_(std::move(postFn)) {}

  void registerModule(std::unique_ptr<ElurModule> m);
  void dispatch(int callId, const std::string &module,
                const std::string &command, const std::string &argsJson);
  void cancel(int callId);
  int sessionId() const { return sessionId_; }
  // Identidad de la app montada (basename del bundle) — la usan los
  // bindings para aislar estado persistente por app (kv, futuros).
  const std::string &appId() const { return appId_; }
  void setAppId(const std::string &id) { appId_ = id; }
  // ADR-0181 — factory declarada por el módulo (paridad
  // ModuleRegistry.platformViewFactory.kt): vacío = el módulo no
  // existe o no declara esa vista.
  PvFactory platformViewFactory(const std::string &module,
                                const std::string &view) const;

private:
  void dispatchCtl(int callId, const std::string &command,
                   const std::string &argsJson);
  void endAllSessions();
  void postResult(int callId, bool ok, const std::string &json);
  void postEvent(const std::string &module, const std::string &event,
                 const std::string &dataJson);

  std::function<void(const char *, const char *)> post_;
  std::unordered_map<std::string, std::unique_ptr<ElurModule>> modules_;
  std::unordered_set<std::string> subscriptions_; // "mod:ev"
  std::unordered_map<int, ElurModule *> inFlight_;
  int sessionId_ = 0;
  std::string appId_ = "app";
};

extern ModuleRegistry *g_registry;

void initRegistry(std::function<void(const char *, const char *)> postFn);
ModuleRegistry &registry();
// Punto de extensión del registrar generado (ADR-0103 linux):
// el build emite `elur_module_registrar.cpp` con esta función —
// una línea register por bindings.linux del grafo.
void registerGeneratedModules();

} // namespace elur::modules
