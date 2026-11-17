// elur_events.h — envelope de evento host→JS compartido por los
// aplicadores del target Linux (Platform Views y el carril Skia
// opt-in, ADR-0123). Un solo constructor del envelope garantiza el
// contrato de src/events.ts en ambos renderers.
//
// merge: el payload JSON del attach ({"key":…} de filas template) se
// fusiona en data — mismo algoritmo que callEventHandler de Kotlin.
#pragma once

#include <cinttypes>
#include <cstdio>
#include <functional>
#include <cstdint>
#include <windows.h>
#include <string>
#include <unordered_map>

namespace elur {

// src/events.ts EVENT_CONTRACT_VERSION (ADR-0179).
constexpr int EVENT_CONTRACT_V = 5;

inline int64_t hostNowMs() { return (int64_t)GetTickCount64(); }

struct EventBind {
  std::string handler;
  bool continuous = false;
  std::string payload; // JSON objeto — se mergea en data del envelope
};

// Callbacks que el host registra (call into JS).
struct HostCallbacks {
  std::function<void(const char *name)> callHandler;
  std::function<void(const char *name, const char *value)> callHandlerStr;
};

// Emite el envelope {v,event,origin,ts,data} al handler del bind.
inline void emitHostEvent(const HostCallbacks &cb, const EventBind &bind,
                          const char *event, const char *origin,
                          const std::string &dataJson) {
  std::string data = dataJson;
  if (bind.payload.size() > 2 && bind.payload.front() == '{' &&
      !data.empty() && data.back() == '}') {
    std::string inner = bind.payload.substr(1, bind.payload.size() - 2);
    data.pop_back();
    if (data.back() != '{')
      data += ',';
    data += inner + "}";
  }
  char ts[32];
  snprintf(ts, sizeof(ts), "%" PRId64, hostNowMs());
  std::string env = "{\"v\":" + std::to_string(EVENT_CONTRACT_V) +
                    ",\"event\":\"" + event + "\",\"origin\":\"" + origin +
                    "\",\"ts\":" + ts + ",\"data\":" + data + "}";
  cb.callHandlerStr(bind.handler.c_str(), env.c_str());
}

} // namespace elur
