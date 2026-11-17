// elur_modules.cpp — ver header. Port de ModuleRegistry.kt: ctl
// reservado, epoch por handshake, suscripciones gated, reply
// exactamente-una-vez. ABI de módulos v7 (paridad con
// MODULE_ABI_VERSION del registry Android).
//
// Permission.request en Linux (ADR-0093 — aproximación declarada):
// el escritorio no tiene runtime-prompt por permiso de la app —
// GeoClue autoriza vía su agente de sistema. El registry responde
// {granted:true} para ids declarados; la autorización real queda
// en el servicio (locate devuelve permission_denied/unavailable
// si el agente la niega).

#include "elur_modules.h"
#include "elur_host_win.h"
#include <cctype>
#include <cstdio>
#include <cstdlib>
#include <cstdio>
#include <clocale>

namespace elur::modules {

// strtod locale-independiente (paridad g_ascii_strtod): el wire usa
// "." decimal siempre; bajo es_ES strtod romperia el parseo.
_locale_t cLocale() {
  static _locale_t loc = _create_locale(LC_NUMERIC, "C");
  return loc;
}

static const int MODULE_ABI_VERSION = 7;
static const char *CTL_MODULE = "__elur_module_ctl";

ModuleRegistry *g_registry = nullptr;

// ── mini JSON ──────────────────────────────────────────────────────

namespace {

struct P {
  const char *s, *e;
  bool ws() {
    while (s < e && isspace((unsigned char)*s))
      s++;
    return s < e;
  }
  bool lit(const char *w) {
    size_t n = strlen(w);
    if ((size_t)(e - s) < n || strncmp(s, w, n))
      return false;
    s += n;
    return true;
  }
  bool parse(Json &j) {
    if (!ws())
      return false;
    switch (*s) {
    case '{':
      s++;
      j.kind = Json::Obj;
      if (ws() && *s == '}') {
        s++;
        return true;
      }
      for (;;) {
        if (!ws() || *s != '"')
          return false;
        s++;
        std::string k;
        if (!parseStr(k))
          return false;
        if (!ws() || *s != ':')
          return false;
        s++;
        if (!parse(j.obj[k]))
          return false;
        if (!ws())
          return false;
        if (*s == ',') {
          s++;
          continue;
        }
        if (*s == '}') {
          s++;
          return true;
        }
        return false;
      }
    case '[':
      s++;
      j.kind = Json::Arr;
      if (ws() && *s == ']') {
        s++;
        return true;
      }
      for (;;) {
        Json v;
        if (!parse(v))
          return false;
        j.arr.push_back(std::move(v));
        if (!ws())
          return false;
        if (*s == ',') {
          s++;
          continue;
        }
        if (*s == ']') {
          s++;
          return true;
        }
        return false;
      }
    case '"':
      s++;
      j.kind = Json::Str;
      return parseStr(j.str);
    case 't':
      j.kind = Json::Bool;
      j.b = true;
      return lit("true");
    case 'f':
      j.kind = Json::Bool;
      return lit("false");
    case 'n':
      return lit("null");
    default: {
      // g_ascii_strtod — locale-independiente: bajo es_ES strtod
      // traga la coma como separador decimal ("700,\n" → consume la
      // coma, el parser cae). Wire JSON siempre punto.
      char *end = nullptr;
      j.num = _strtod_l(s, &end, cLocale());
      if (end == s)
        return false;
      j.kind = Json::Num;
      s = end;
      return true;
    }
    }
  }
  bool parseStr(std::string &out) {
    while (s < e && *s != '"') {
      char c = *s++;
      if (c == '\\' && s < e) {
        char x = *s++;
        if (x == 'u' && e - s >= 4) {
          unsigned cp =
              (unsigned)strtoul(std::string(s, 4).c_str(), nullptr, 16);
          s += 4;
          // Par surrogate escapado (\uD83C\uDFA8) → un code point astral
          // en 4 bytes; codificar cada mitad por separado daría CESU-8,
          // que no es UTF-8 válido.
          if (cp >= 0xD800 && cp < 0xDC00 && e - s >= 6 && s[0] == '\\' &&
              s[1] == 'u') {
            unsigned lo =
                (unsigned)strtoul(std::string(s + 2, 4).c_str(), nullptr, 16);
            if (lo >= 0xDC00 && lo < 0xE000) {
              cp = 0x10000 + ((cp - 0xD800) << 10) + (lo - 0xDC00);
              s += 6;
            }
          }
          if (cp < 0x80)
            out += (char)cp;
          else if (cp < 0x800) {
            out += (char)(0xC0 | (cp >> 6));
            out += (char)(0x80 | (cp & 63));
          } else if (cp < 0x10000) {
            out += (char)(0xE0 | (cp >> 12));
            out += (char)(0x80 | ((cp >> 6) & 63));
            out += (char)(0x80 | (cp & 63));
          } else {
            out += (char)(0xF0 | (cp >> 18));
            out += (char)(0x80 | ((cp >> 12) & 63));
            out += (char)(0x80 | ((cp >> 6) & 63));
            out += (char)(0x80 | (cp & 63));
          }
          continue;
        }
        out += x == 'n'   ? '\n'
               : x == 't' ? '\t'
               : x == 'r' ? '\r'
               : x == 'b' ? '\b'
               : x == 'f' ? '\f'
                          : x;
      } else
        out += c;
    }
    if (s >= e)
      return false;
    s++;
    return true;
  }
};

} // namespace

bool jsonParse(const std::string &s, Json &out) {
  P p{s.c_str(), s.c_str() + s.size()};
  bool ok = p.parse(out) && (p.ws() ? p.s == p.e : true);
  if (!ok && getenv("ELUR_DEBUG"))
    fprintf(stderr, "[jsonParse] fallo en offset %ld de %zu: %.40s",
              (long)(p.s - s.c_str()), s.size(), p.s);
  return ok;
}

// RFC 8259 §7: `"`, `\` y todo control < 0x20 se escapan — un control
// crudo invalida el JSON entero (el backend JS descarta la reply).
// Bytes ≥ 0x80 pasan tal cual (UTF-8).
std::string jsonEscape(const std::string &s) {
  std::string o;
  o.reserve(s.size());
  for (char ch : s) {
    unsigned char c = (unsigned char)ch;
    switch (c) {
    case '"':
      o += "\\\"";
      break;
    case '\\':
      o += "\\\\";
      break;
    case '\b':
      o += "\\b";
      break;
    case '\f':
      o += "\\f";
      break;
    case '\n':
      o += "\\n";
      break;
    case '\r':
      o += "\\r";
      break;
    case '\t':
      o += "\\t";
      break;
    default:
      if (c < 0x20) {
        char b[8];
        snprintf(b, sizeof(b), "\\u%04x", c);
        o += b;
      } else
        o += ch;
    }
  }
  return o;
}
std::string jsonQuote(const std::string &s) {
  return "\"" + jsonEscape(s) + "\"";
}

// ── replies ────────────────────────────────────────────────────────

void ModuleRegistry::postResult(int callId, bool ok, const std::string &json) {
  char head[64];
  snprintf(head, sizeof(head), "{\"callId\":%d,\"ok\":%s,", callId,
           ok ? "true" : "false");
  post_("__elur_module_result", (std::string(head) + json + "}").c_str());
}

void ModuleRegistry::postEvent(const std::string &module,
                               const std::string &event,
                               const std::string &dataJson) {
  char head[64];
  snprintf(head, sizeof(head), "\"sessionId\":%d", sessionId_);
  post_("__elur_module_event",
        (std::string("{\"module\":") + jsonQuote(module) +
         ",\"event\":" + jsonQuote(event) + "," + head +
         ",\"data\":" + (dataJson.empty() ? "{}" : dataJson) + "}")
            .c_str());
}

// ── dispatch ───────────────────────────────────────────────────────

void ModuleRegistry::registerModule(std::unique_ptr<ElurModule> m) {
  std::string n = m->name();
  // Event source: emisor gated — solo sale si hay suscriptor vivo.
  if (auto *es = dynamic_cast<ElurEventSource *>(m.get())) {
    std::string mod = n;
    es->attachEmit(
        [this, mod](const std::string &event, const std::string &dataJson) {
          if (subscriptions_.count(mod + ":" + event) == 0)
            return;
          postEvent(mod, event, dataJson);
        });
  }
  modules_[n] = std::move(m);
}

PvFactory ModuleRegistry::platformViewFactory(const std::string &module,
                                              const std::string &view) const {
  auto it = modules_.find(module);
  if (it == modules_.end())
    return nullptr;
  auto *src = dynamic_cast<ElurPlatformViewSource *>(it->second.get());
  if (!src)
    return nullptr;
  const auto &pvs = src->platformViews();
  auto f = pvs.find(view);
  return f == pvs.end() ? nullptr : f->second;
}

void ModuleRegistry::endAllSessions() {
  for (auto &kv : modules_)
    kv.second->onSessionEnd();
  inFlight_.clear();
}

void ModuleRegistry::dispatch(int callId, const std::string &module,
                              const std::string &command,
                              const std::string &argsJson) {
  if (module == CTL_MODULE) {
    dispatchCtl(callId, command, argsJson);
    return;
  }
  auto it = modules_.find(module);
  if (it == modules_.end()) {
    postResult(callId, false,
               "\"error\":{\"code\":\"module_not_found\",\"message\":" +
                   jsonQuote("módulo '" + module + "' no registrado") + "}");
    return;
  }
  ElurModule *m = it->second.get();
  // Comando estándar (spec §10.2, ADR-0093): lo atiende el registry
  // contra los permisos declarados — el módulo no lo implementa.
  if (command == "permission.request") {
    Json args;
    std::string id;
    if (jsonParse(argsJson, args))
      if (const Json *v = args.get("id"))
        id = v->str;
    auto perms = m->permissions();
    if (id.empty() || perms.find(id) == perms.end()) {
      postResult(
          callId, false,
          "\"error\":{\"code\":\"unknown_command\",\"message\":" +
              jsonQuote("permiso '" + id + "' no declarado en " + module) +
              "}");
      return;
    }
    // Aproximación declarada: el escritorio autoriza fuera de banda
    // (agente GeoClue / keyring). Sin prompt — concedido.
    postResult(callId, true, "\"data\":{\"granted\":true}");
    return;
  }
  inFlight_[callId] = m;
  Reply reply = [this, callId](bool ok, const std::string &json) {
    inFlight_.erase(callId);
    postResult(callId, ok,
               std::string(ok ? "\"data\":" : "\"error\":") +
                   (json.empty() ? "{}" : json));
  };
  m->onCommand(callId, command, argsJson, reply);
}

void ModuleRegistry::cancel(int callId) {
  auto it = inFlight_.find(callId);
  if (it != inFlight_.end())
    it->second->onCancel(callId);
}

void ModuleRegistry::dispatchCtl(int callId, const std::string &command,
                                 const std::string &argsJson) {
  if (command == "handshake") {
    sessionId_++;
    subscriptions_.clear();
    endAllSessions();
    std::string mods = "[";
    bool first = true;
    for (auto &kv : modules_) {
      if (!first)
        mods += ",";
      mods += jsonQuote(kv.first);
      first = false;
    }
    mods += "]";
    // El payload crece con cada módulo registrado — buffer fijo aquí
    // truncaba el JSON (handshake descartado como "payload inválido").
    const std::string data =
        "{\"sessionId\":" + std::to_string(sessionId_) +
        ",\"platform\":\"linux\",\"primitives\":[],\"modules\":" + mods +
        ",\"moduleAbi\":" + std::to_string(MODULE_ABI_VERSION) + "}";
    postResult(callId, true, std::string("\"data\":") + data);
    return;
  }
  if (command == "subscribe" || command == "unsubscribe") {
    Json args;
    if (!jsonParse(argsJson, args)) {
      postResult(callId, false,
                 "\"error\":{\"code\":\"internal\",\"message\":"
                 "\"args ctl inválidos\"}");
      return;
    }
    std::string mod = args.get("module") ? args.get("module")->str : "";
    std::string ev = args.get("event") ? args.get("event")->str : "";
    const Json *sid = args.get("sessionId");
    if (sid && sid->kind == Json::Num && sid->num > 0 &&
        (int)sid->num != sessionId_) {
      char m[160];
      snprintf(m, sizeof(m), "suscripción de epoch %d en sesión %d",
               (int)sid->num, sessionId_);
      postResult(callId, false,
                 std::string("\"error\":{\"code\":\"session_reset\","
                             "\"message\":") +
                     jsonQuote(m) + "}");
      return;
    }
    auto it = modules_.find(mod);
    bool sub = command == "subscribe";
    std::string key = mod + ":" + ev;
    if (sub) {
      // Alta a módulo inexistente = fail-loud.
      if (it == modules_.end()) {
        postResult(callId, false,
                   "\"error\":{\"code\":\"module_not_found\",\"message\":" +
                       jsonQuote("suscripción a '" + mod + "' no registrado") +
                       "}");
        return;
      }
      if (subscriptions_.insert(key).second)
        if (auto *es = dynamic_cast<ElurEventSource *>(it->second.get()))
          es->onEventSubscription(ev, true);
    } else {
      // Baja idempotente.
      if (subscriptions_.erase(key) > 0 && it != modules_.end())
        if (auto *es = dynamic_cast<ElurEventSource *>(it->second.get()))
          es->onEventSubscription(ev, false);
    }
    postResult(callId, true, "\"data\":{}");
    return;
  }
  if (command == "release-all") {
    endAllSessions();
    postResult(callId, true, "\"data\":{}");
    return;
  }
  if (command.rfind("cesm.", 0) == 0) {
    // Sin CESM en el host Linux — fail-loud declarado.
    postResult(callId, false,
               "\"error\":{\"code\":\"unavailable\",\"message\":"
               "\"CESM no activo en el host\"}");
    return;
  }
  postResult(callId, false,
             "\"error\":{\"code\":\"unknown_command\",\"message\":" +
                 jsonQuote("ctl '" + command + "' desconocido") + "}");
}

// ── wiring ─────────────────────────────────────────────────────────

void initRegistry(std::function<void(const char *, const char *)> postFn) {
  if (!g_registry)
    g_registry = new ModuleRegistry(std::move(postFn));
  registerGeneratedModules();
}

ModuleRegistry &registry() { return *g_registry; }

// El registrar de bindings (ADR-0103) lo define el archivo generado;
// en Windows M1 el stub vive en elur_ui_module_win.cpp (MSVC no tiene
// símbolo débil ELF).

} // namespace elur::modules
