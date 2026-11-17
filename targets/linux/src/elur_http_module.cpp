// elur_http_module.cpp — módulo builtin "http" (ADR-0184 / ADR-0188):
// transporte HTTP sobre libsoup-3.0 (paridad con ElurHttpModule.kt).
//
// Comando "request":
//   input  { method, url, headers?, body?, allow?, allowPrivate? }
//   output { status, body, finalUrl }
//
// Seguridad de egreso (ADR-0188):
// - Sin redirects automáticos (SOUP_MESSAGE_NO_REDIRECT): cada salto 3xx
//   re-valida esquema http(s) y destino (máximo 5 saltos).
// - Con `allow` explícito: cada salto debe coincidir con `host[:port]`.
// - Sin `allow` y sin `allowPrivate:true`: se resuelven las IPs del host
//   y se deniega loopback/link-local/site-local/multicast/any-local.
// - Cuerpo de respuesta acotado a 4 MiB ("body_too_large") y timeout 10 s.
// - Cancelación cooperativa por `callId` vía GCancellable (`onCancel`).

#include "elur_modules.h"

#include <gio/gio.h>
#include <glib.h>
#include <libsoup/soup.h>

#include <algorithm>
#include <cctype>
#include <memory>
#include <string>
#include <unordered_map>
#include <vector>

namespace {

constexpr gsize kMaxBodyBytes = 4 * 1024 * 1024;
constexpr int kMaxRedirects = 5;
constexpr guint kTimeoutSec = 10;

std::string toLower(std::string s) {
  for (char &c : s)
    c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
  return s;
}

bool isBlockedIp(GInetAddress *addr) {
  if (!addr)
    return true;
  if (g_inet_address_get_is_any(addr) ||
      g_inet_address_get_is_loopback(addr) ||
      g_inet_address_get_is_link_local(addr) ||
      g_inet_address_get_is_site_local(addr) ||
      g_inet_address_get_is_multicast(addr)) {
    return true;
  }
  // Unique-local IPv6 (fc00::/7) y IPv4-mapped loopback/private.
  if (g_inet_address_get_family(addr) == G_SOCKET_FAMILY_IPV6) {
    const guint8 *b = g_inet_address_to_bytes(addr);
    if (b) {
      if ((b[0] & 0xfe) == 0xfc)
        return true;
      bool v4Mapped = true;
      for (int i = 0; i < 10; ++i)
        if (b[i] != 0)
          v4Mapped = false;
      if (v4Mapped && b[10] == 0xff && b[11] == 0xff) {
        guint8 a = b[12], c = b[13];
        if (a == 0 || a == 10 || a == 127 ||
            (a == 169 && c == 254) ||
            (a == 172 && c >= 16 && c <= 31) ||
            (a == 192 && c == 168) || a >= 224) {
          return true;
        }
      }
    }
  } else if (g_inet_address_get_family(addr) == G_SOCKET_FAMILY_IPV4) {
    const guint8 *b = g_inet_address_to_bytes(addr);
    if (b) {
      guint8 a = b[0], c = b[1];
      if (a == 100 && c >= 64 && c <= 127)
        return true; // CGNAT 100.64.0.0/10
    }
  }
  return false;
}

std::string authorityOf(GUri *uri) {
  const char *host = g_uri_get_host(uri);
  if (!host || !*host)
    return "";
  std::string h = toLower(host);
  if (h.find(':') != std::string::npos && h.front() != '[')
    h = "[" + h + "]";
  int port = g_uri_get_port(uri);
  if (port > 0)
    h += ":" + std::to_string(port);
  return h;
}

bool checkEgressSync(GUri *uri, const std::vector<std::string> &allow,
                     bool hasAllow, bool allowPrivate, std::string &errCode,
                     std::string &errMsg) {
  const char *scheme = g_uri_get_scheme(uri);
  if (!scheme) {
    errCode = "egress_denied";
    errMsg = "URL sin esquema";
    return false;
  }
  std::string sc = toLower(scheme);
  if (sc != "http" && sc != "https") {
    errCode = "egress_denied";
    errMsg = "esquema no permitido: " + sc;
    return false;
  }
  const char *host = g_uri_get_host(uri);
  if (!host || !*host) {
    errCode = "bad_request";
    errMsg = "URL sin host";
    return false;
  }
  if (hasAllow) {
    std::string auth = authorityOf(uri);
    std::string hostOnly = toLower(host);
    bool matched = false;
    for (const auto &a : allow) {
      if (a == auth || (g_uri_get_port(uri) <= 0 && a == hostOnly)) {
        matched = true;
        break;
      }
    }
    if (!matched) {
      errCode = "egress_denied";
      errMsg = "host fuera de allowlist: " + auth;
      return false;
    }
    return true;
  }
  if (allowPrivate)
    return true;

  GInetAddress *lit = g_inet_address_new_from_string(host);
  if (lit) {
    bool blocked = isBlockedIp(lit);
    g_object_unref(lit);
    if (blocked) {
      errCode = "egress_denied";
      errMsg = "IP reservada denegada";
      return false;
    }
    return true;
  }

  GResolver *resolver = g_resolver_get_default();
  GError *rerr = nullptr;
  GList *addrs = g_resolver_lookup_by_name(resolver, host, nullptr, &rerr);
  g_object_unref(resolver);
  if (rerr || !addrs) {
    if (rerr)
      g_error_free(rerr);
    errCode = "network";
    errMsg = std::string("fallo DNS para ") + host;
    return false;
  }
  bool blocked = false;
  for (GList *l = addrs; l != nullptr; l = l->next) {
    if (isBlockedIp(G_INET_ADDRESS(l->data))) {
      blocked = true;
      break;
    }
  }
  g_resolver_free_addresses(addrs);
  if (blocked) {
    errCode = "egress_denied";
    errMsg = std::string("destino privado denegado: ") + host;
    return false;
  }
  return true;
}

class ElurHttpModule : public elur::modules::ElurModule {
public:
  ElurHttpModule() {
    session_ = soup_session_new();
    soup_session_set_timeout(session_, kTimeoutSec);
  }

  ~ElurHttpModule() override {
    cancelAll();
    if (session_)
      g_object_unref(session_);
  }

  std::string name() const override { return "http"; }

  void onCancel(int callId) override {
    auto it = active_.find(callId);
    if (it != active_.end()) {
      g_cancellable_cancel(it->second);
    }
  }

  void onSessionEnd() override { cancelAll(); }

  void onCommand(int callId, const std::string &command,
                 const std::string &argsJson,
                 elur::modules::Reply reply) override {
    if (command != "request") {
      replyErr(reply, "unknown_command", "comando desconocido: " + command);
      return;
    }
    elur::modules::Json args;
    if (!elur::modules::jsonParse(argsJson, args)) {
      replyErr(reply, "bad_request", "args JSON inválido");
      return;
    }
    const auto *u = args.get("url");
    if (!u || u->kind != elur::modules::Json::Str || u->str.empty()) {
      replyErr(reply, "bad_request", "url vacía");
      return;
    }
    auto state = std::make_shared<ReqState>();
    state->mod = this;
    state->callId = callId;
    state->method = "GET";
    if (const auto *m = args.get("method");
        m && m->kind == elur::modules::Json::Str && !m->str.empty()) {
      state->method = m->str;
      for (char &c : state->method)
        c = static_cast<char>(std::toupper(static_cast<unsigned char>(c)));
    }
    state->currentUrl = u->str;
    if (const auto *b = args.get("body");
        b && b->kind == elur::modules::Json::Str) {
      state->hasBody = true;
      state->body = b->str;
    }
    if (const auto *h = args.get("headers");
        h && h->kind == elur::modules::Json::Obj) {
      for (const auto &kv : h->obj) {
        if (kv.second.kind == elur::modules::Json::Str)
          state->headers.emplace_back(kv.first, kv.second.str);
      }
    }
    if (const auto *al = args.get("allow");
        al && al->kind == elur::modules::Json::Arr) {
      state->hasAllow = true;
      for (const auto &item : al->arr) {
        if (item.kind == elur::modules::Json::Str)
          state->allow.push_back(toLower(item.str));
      }
    }
    if (const auto *ap = args.get("allowPrivate");
        ap && ap->kind == elur::modules::Json::Bool) {
      state->allowPrivate = ap->b;
    }
    state->cancellable = g_cancellable_new();
    state->reply = std::move(reply);
    active_[callId] = state->cancellable;
    startHop(state);
  }

private:
  struct ReqState : std::enable_shared_from_this<ReqState> {
    ElurHttpModule *mod = nullptr;
    int callId = 0;
    std::string method;
    std::string currentUrl;
    bool hasBody = false;
    std::string body;
    std::vector<std::pair<std::string, std::string>> headers;
    bool hasAllow = false;
    std::vector<std::string> allow;
    bool allowPrivate = false;
    int hops = 0;
    GCancellable *cancellable = nullptr;
    SoupMessage *msg = nullptr;
    elur::modules::Reply reply;
    ~ReqState() {
      if (msg)
        g_object_unref(msg);
      if (cancellable)
        g_object_unref(cancellable);
    }
  };

  static void replyErr(const elur::modules::Reply &reply,
                       const std::string &code, const std::string &msg) {
    reply(false, "{\"code\":" + elur::modules::jsonQuote(code) +
                     ",\"message\":" + elur::modules::jsonQuote(msg) + "}");
  }

  void cleanupCall(int callId) { active_.erase(callId); }

  void cancelAll() {
    for (auto &kv : active_)
      g_cancellable_cancel(kv.second);
    active_.clear();
  }

  void startHop(const std::shared_ptr<ReqState> &st) {
    if (g_cancellable_is_cancelled(st->cancellable)) {
      cleanupCall(st->callId);
      replyErr(st->reply, "cancelled", "petición cancelada");
      return;
    }
    GError *uerr = nullptr;
    GUri *uri = g_uri_parse(st->currentUrl.c_str(), G_URI_FLAGS_NONE, &uerr);
    if (!uri) {
      std::string m = uerr ? uerr->message : "URL inválida";
      if (uerr)
        g_error_free(uerr);
      cleanupCall(st->callId);
      replyErr(st->reply, "bad_request", m);
      return;
    }
    std::string errCode, errMsg;
    if (!checkEgressSync(uri, st->allow, st->hasAllow, st->allowPrivate,
                         errCode, errMsg)) {
      g_uri_unref(uri);
      cleanupCall(st->callId);
      replyErr(st->reply, errCode, errMsg);
      return;
    }
    if (st->msg) {
      g_object_unref(st->msg);
      st->msg = nullptr;
    }
    st->msg = soup_message_new_from_uri(st->method.c_str(), uri);
    g_uri_unref(uri);
    if (!st->msg) {
      cleanupCall(st->callId);
      replyErr(st->reply, "bad_request", "no se pudo crear SoupMessage");
      return;
    }
    soup_message_add_flags(st->msg, SOUP_MESSAGE_NO_REDIRECT);
    SoupMessageHeaders *reqHdrs = soup_message_get_request_headers(st->msg);
    std::string contentType = "text/plain; charset=utf-8";
    for (const auto &kv : st->headers) {
      if (toLower(kv.first) == "content-type")
        contentType = kv.second;
      else
        soup_message_headers_append(reqHdrs, kv.first.c_str(),
                                    kv.second.c_str());
    }
    if (st->hasBody && st->method != "GET" && st->method != "HEAD") {
      GBytes *gb = g_bytes_new(st->body.data(), st->body.size());
      soup_message_set_request_body_from_bytes(st->msg, contentType.c_str(),
                                               gb);
      g_bytes_unref(gb);
    }

    auto *holder = new std::shared_ptr<ReqState>(st);
    soup_session_send_and_read_async(session_, st->msg, G_PRIORITY_DEFAULT,
                                     st->cancellable, &ElurHttpModule::onSent,
                                     holder);
  }

  static void onSent(GObject *source, GAsyncResult *res, gpointer userData) {
    std::unique_ptr<std::shared_ptr<ReqState>> holder(
        static_cast<std::shared_ptr<ReqState> *>(userData));
    std::shared_ptr<ReqState> st = *holder;
    GError *err = nullptr;
    GBytes *bytes =
        soup_session_send_and_read_finish(SOUP_SESSION(source), res, &err);
    if (err) {
      bool cancelled = g_error_matches(err, G_IO_ERROR, G_IO_ERROR_CANCELLED);
      std::string msg = err->message ? err->message : "error de red";
      g_error_free(err);
      if (bytes)
        g_bytes_unref(bytes);
      st->mod->cleanupCall(st->callId);
      replyErr(st->reply, cancelled ? "cancelled" : "network", msg);
      return;
    }
    guint status = soup_message_get_status(st->msg);
    if (status == 301 || status == 302 || status == 303 || status == 307 ||
        status == 308) {
      if (bytes)
        g_bytes_unref(bytes);
      SoupMessageHeaders *rh = soup_message_get_response_headers(st->msg);
      const char *loc = rh ? soup_message_headers_get_one(rh, "Location")
                           : nullptr;
      if (loc && *loc) {
        if (st->hops >= kMaxRedirects) {
          st->mod->cleanupCall(st->callId);
          replyErr(st->reply, "too_many_redirects", "demasiados redirects");
          return;
        }
        GUri *baseUri = soup_message_get_uri(st->msg);
        GUri *nextUri =
            g_uri_parse_relative(baseUri, loc, G_URI_FLAGS_NONE, nullptr);
        if (!nextUri) {
          st->mod->cleanupCall(st->callId);
          replyErr(st->reply, "bad_request", "Location redirect inválido");
          return;
        }
        char *nextStr = g_uri_to_string(nextUri);
        st->currentUrl = nextStr ? nextStr : "";
        g_free(nextStr);
        g_uri_unref(nextUri);
        st->hops++;
        if (status == 303 ||
            ((status == 301 || status == 302) && st->method == "POST")) {
          st->method = "GET";
          st->hasBody = false;
          st->body.clear();
        }
        st->mod->startHop(st);
        return;
      }
    }

    gsize len = 0;
    const char *raw =
        bytes ? static_cast<const char *>(g_bytes_get_data(bytes, &len)) : "";
    if (len > kMaxBodyBytes) {
      if (bytes)
        g_bytes_unref(bytes);
      st->mod->cleanupCall(st->callId);
      replyErr(st->reply, "body_too_large", "respuesta supera 4 MiB");
      return;
    }
    std::string bodyStr(raw ? raw : "", len);
    if (bytes)
      g_bytes_unref(bytes);
    st->mod->cleanupCall(st->callId);
    st->reply(true, "{\"status\":" + std::to_string(status) +
                        ",\"body\":" + elur::modules::jsonQuote(bodyStr) +
                        ",\"finalUrl\":" +
                        elur::modules::jsonQuote(st->currentUrl) + "}");
  }

  SoupSession *session_ = nullptr;
  std::unordered_map<int, GCancellable *> active_;
};

} // namespace

void elurRegisterHttpModule() {
  elur::modules::registry().registerModule(std::make_unique<ElurHttpModule>());
}
