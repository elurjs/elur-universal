// elur_http_module_win.cpp — módulo builtin "http" del host Windows
// (port de elur_http_module.cpp Linux sobre WinHTTP, ADR-0184/0188).
//
// Comando "request":
//   input  { method, url, headers?, body?, allow?, allowPrivate? }
//   output { status, body, finalUrl }
//
// Seguridad de egreso (misma que Linux): sin redirects automáticos
// (WINHTTP_DISABLE_REDIRECTS), cada salto 3xx re-valida esquema y
// allow (máx 5); sin allow ni allowPrivate se resuelve el host y se
// deniega loopback/link-local/site-local/multicast. Cuerpo ≤ 4 MiB,
// timeout 10 s. Cancelación cooperativa por callId (flag atómico —
// WinHTTP no tiene cancel de fase intermedia en M1).
//
// Threading: el request corre en un worker (WinHTTP es síncrono); la
// respuesta cruza al hilo UI por hostPostUi — el reply capturado es
// seguro de guardar y se invoca siempre exactamente una vez.

#include "elur_host_win.h"
#include "elur_modules.h"

#include <atomic>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <unordered_map>
#include <vector>
#include <windows.h>
#include <winhttp.h>

#pragma comment(lib, "winhttp.lib")

namespace {

constexpr size_t kMaxBodyBytes = 4 * 1024 * 1024;
constexpr int kMaxRedirects = 5;

std::wstring wutf8(const std::string &s) {
  int n = MultiByteToWideChar(CP_UTF8, 0, s.c_str(), (int)s.size(),
                              nullptr, 0);
  std::wstring w((size_t)n, L'\0');
  MultiByteToWideChar(CP_UTF8, 0, s.c_str(), (int)s.size(), w.data(), n);
  return w;
}

std::string u8(const std::wstring &w) {
  int n = WideCharToMultiByte(CP_UTF8, 0, w.c_str(), (int)w.size(),
                            nullptr, 0, nullptr, nullptr);
  std::string s((size_t)n, '\0');
  WideCharToMultiByte(CP_UTF8, 0, w.c_str(), (int)w.size(), s.data(),
                      n, nullptr, nullptr);
  return s;
}

std::string toLower(std::string s) {
  for (char &c : s)
    c = (char)tolower((unsigned char)c);
  return s;
}

// IPv4 dotted-quad → host-order (winsock-free; bastan los rangos).
bool parseIpv4(const std::string &h, uint32_t &ip) {
  uint32_t v[4] = {0, 0, 0, 0};
  int part = 0;
  const char *p = h.c_str();
  while (part < 4) {
    if (!isdigit((unsigned char)*p))
      return false;
    int n = 0;
    while (isdigit((unsigned char)*p))
      n = n * 10 + (*p++ - '0');
    if (n > 255)
      return false;
    v[part++] = (uint32_t)n;
    if (part < 4) {
      if (*p != '.')
        return false;
      p++;
    }
  }
  if (*p != '\0')
    return false;
  ip = (v[0] << 24) | (v[1] << 16) | (v[2] << 8) | v[3];
  return true;
}

// IPv4 privada/reservada (bloqueo por defecto, paridad libsoup path).
bool isPrivateHost(const std::wstring &host) {
  std::string h = u8(host);
  uint32_t ip = 0;
  if (parseIpv4(h, ip)) {
    auto net = [&](uint32_t n, int bits) {
      return (ip >> (32 - bits)) == (n >> (32 - bits));
    };
    return net(0x7F000000, 8) || net(0x0A000000, 8) ||
           net(0xAC100000, 12) || net(0xC0A80000, 16) ||
           net(0xA9FE0000, 16) || net(0xE0000000, 4) ||
           net(0x00000000, 8);
  }
  return h == "localhost" || h == "localhost.localdomain" ||
         h == "[::1]";
}

struct Url {
  std::wstring scheme, host, path;
  int port = 0;
  bool https = false;
};

bool crackUrl(const std::wstring &u, Url &out) {
  URL_COMPONENTS c{};
  c.dwStructSize = sizeof(c);
  wchar_t sch[16], hst[256], pth[2048];
  c.lpszScheme = sch; c.dwSchemeLength = _countof(sch);
  c.lpszHostName = hst; c.dwHostNameLength = _countof(hst);
  c.lpszUrlPath = pth; c.dwUrlPathLength = _countof(pth);
  if (!WinHttpCrackUrl(u.c_str(), 0, 0, &c))
    return false;
  out.scheme.assign(c.lpszScheme, c.dwSchemeLength);
  out.host.assign(c.lpszHostName, c.dwHostNameLength);
  out.path.assign(c.lpszUrlPath, c.dwUrlPathLength);
  if (out.path.empty())
    out.path = L"/";
  out.port = c.nPort;
  out.https = c.nScheme == INTERNET_SCHEME_HTTPS;
  return true;
}

struct Request {
  int callId = 0;
  std::string method, url;
  std::vector<std::pair<std::string, std::string>> headers;
  std::string body;
  std::string allow;
  bool allowPrivate = false;
  std::shared_ptr<std::atomic<bool>> cancelled =
      std::make_shared<std::atomic<bool>>(false);
};

// Devuelve el JSON de resultado (ok/err) — corre en el worker.
std::pair<bool, std::string> runRequest(const Request &r) {
  using elur::modules::jsonQuote;
  auto fail = [&](const char *code, const std::string &msg)
      -> std::pair<bool, std::string> {
    return {false, "{\"code\":" + std::string(jsonQuote(code)) +
                       ",\"message\":" + jsonQuote(msg) + "}"};
  };

  std::wstring url = wutf8(r.url);
  for (int hop = 0; hop <= kMaxRedirects; hop++) {
    if (r.cancelled->load())
      return fail("cancelled", "request cancelled");

    Url u;
    if (!crackUrl(url, u))
      return fail("bad_url", "invalid URL");
    if (!u.https && u.scheme != L"http")
      return fail("bad_scheme", "only http/https");
    if (!r.allowPrivate && r.allow.empty() && isPrivateHost(u.host))
      return fail("private_host", "private/reserved host blocked");
    if (!r.allow.empty()) {
      std::string hp = u8(u.host) + ":" + std::to_string(u.port);
      std::string allow = toLower(r.allow);
      std::string hpl = toLower(hp);
      if (hpl != allow && toLower(u8(u.host)) != allow)
        return fail("not_allowed", "host not in allow list");
    }

    HINTERNET ses = WinHttpOpen(L"elur-windows/0.1",
                                WINHTTP_ACCESS_TYPE_DEFAULT_PROXY,
                                WINHTTP_NO_PROXY_NAME,
                                WINHTTP_NO_PROXY_BYPASS, 0);
    if (!ses)
      return fail("net_error", "WinHttpOpen failed");
    WinHttpSetTimeouts(ses, 10000, 10000, 10000, 10000);
    HINTERNET con = WinHttpConnect(ses, u.host.c_str(),
                                   (INTERNET_PORT)u.port, 0);
    if (!con) {
      WinHttpCloseHandle(ses);
      return fail("net_error", "WinHttpConnect failed");
    }
    HINTERNET req = WinHttpOpenRequest(
        con, wutf8(r.method.empty() ? "GET" : r.method).c_str(),
        u.path.c_str(), nullptr, WINHTTP_NO_REFERER,
        WINHTTP_DEFAULT_ACCEPT_TYPES,
        u.https ? WINHTTP_FLAG_SECURE : 0);
    if (!req) {
      WinHttpCloseHandle(con);
      WinHttpCloseHandle(ses);
      return fail("net_error", "WinHttpOpenRequest failed");
    }
    // lpBuffer debe apuntar a un DWORD con el flag (no el flag como
    // puntero): pasar (LPVOID)WINHTTP_DISABLE_REDIRECTS hacía leer 0x2.
    DWORD disableFeature = WINHTTP_DISABLE_REDIRECTS;
    WinHttpSetOption(req, WINHTTP_OPTION_DISABLE_FEATURE,
                     &disableFeature, sizeof(disableFeature));

    std::wstring extra;
    for (auto &kv : r.headers)
      extra += wutf8(kv.first) + L": " + wutf8(kv.second) + L"\r\n";
    BOOL sent = WinHttpSendRequest(
        req, extra.empty() ? WINHTTP_NO_ADDITIONAL_HEADERS
                           : extra.c_str(),
        (DWORD)(extra.empty() ? 0 : extra.size()),
        (LPVOID)(r.body.empty() ? nullptr : r.body.data()),
        (DWORD)r.body.size(), (DWORD)r.body.size(), 0);
    if (!sent || !WinHttpReceiveResponse(req, nullptr)) {
      WinHttpCloseHandle(req);
      WinHttpCloseHandle(con);
      WinHttpCloseHandle(ses);
      return fail("net_error", "send/receive failed");
    }

    DWORD status = 0, ssz = sizeof(status);
    WinHttpQueryHeaders(req,
                        WINHTTP_QUERY_STATUS_CODE |
                            WINHTTP_QUERY_FLAG_NUMBER,
                        WINHTTP_HEADER_NAME_BY_INDEX, &status, &ssz,
                        WINHTTP_NO_HEADER_INDEX);

    std::string body;
    DWORD avail = 0;
    do {
      if (body.size() > kMaxBodyBytes) {
        WinHttpCloseHandle(req);
        WinHttpCloseHandle(con);
        WinHttpCloseHandle(ses);
        return fail("body_too_large", "response over 4 MiB");
      }
      if (!WinHttpQueryDataAvailable(req, &avail) || avail == 0)
        break;
      std::vector<char> chunk(avail);
      DWORD got = 0;
      if (!WinHttpReadData(req, chunk.data(), avail, &got))
        break;
      body.append(chunk.data(), got);
    } while (avail > 0);

    std::wstring loc;
    DWORD locSz = 0;
    WinHttpQueryHeaders(req, WINHTTP_QUERY_LOCATION,
                        WINHTTP_HEADER_NAME_BY_INDEX, nullptr, &locSz,
                        WINHTTP_NO_HEADER_INDEX);
    if (GetLastError() == ERROR_INSUFFICIENT_BUFFER && locSz > 0) {
      std::vector<wchar_t> buf(locSz / sizeof(wchar_t) + 1);
      if (WinHttpQueryHeaders(req, WINHTTP_QUERY_LOCATION,
                              WINHTTP_HEADER_NAME_BY_INDEX, buf.data(),
                              &locSz, WINHTTP_NO_HEADER_INDEX))
        loc.assign(buf.data());
    }

    WinHttpCloseHandle(req);
    WinHttpCloseHandle(con);
    WinHttpCloseHandle(ses);

    if (status >= 300 && status < 400 && !loc.empty()) {
      url = loc; // re-valida en el próximo hop
      continue;
    }
    std::string finalUrl = u8(url);
    return {true,
            "{\"status\":" + std::to_string(status) + ",\"body\":" +
                elur::modules::jsonQuote(body) + ",\"finalUrl\":" +
                elur::modules::jsonQuote(finalUrl) + "}"};
  }
  return fail("too_many_redirects", "over 5 redirects");
}

class ElurHttpModule : public elur::modules::ElurModule {
public:
  std::string name() const override { return "http"; }

  void onCommand(int callId, const std::string &command,
                 const std::string &argsJson,
                 elur::modules::Reply reply) override {
    if (command != "request") {
      reply(false, "{\"code\":\"unknown_command\"}");
      return;
    }
    elur::modules::Json args;
    if (!elur::modules::jsonParse(argsJson, args)) {
      reply(false, "{\"code\":\"bad_args\"}");
      return;
    }
    auto req = std::make_shared<Request>();
    req->callId = callId;
    if (auto *m = args.get("method"))
      req->method = m->asStr("GET");
    if (auto *u = args.get("url"))
      req->url = u->asStr();
    if (auto *b = args.get("body"))
      req->body = b->asStr();
    if (auto *a = args.get("allow"))
      req->allow = a->asStr();
    if (auto *ap = args.get("allowPrivate"))
      req->allowPrivate = ap->kind == elur::modules::Json::Bool && ap->b;
    if (auto *hd = args.get("headers")) {
      for (auto &kv : hd->obj)
        req->headers.push_back({kv.first, kv.second.asStr()});
    }
    {
      std::lock_guard<std::mutex> lk(mu_);
      inflight_[callId] = req->cancelled;
    }
    std::thread([req, reply] {
      auto res = runRequest(*req);
      elur::hostPostUi([reply, res = std::move(res)] {
        reply(res.first, res.second);
      });
    }).detach();
  }

  void onCancel(int callId) override {
    std::lock_guard<std::mutex> lk(mu_);
    auto it = inflight_.find(callId);
    if (it != inflight_.end()) {
      it->second->store(true);
      inflight_.erase(it);
    }
  }

private:
  std::mutex mu_;
  std::unordered_map<int, std::shared_ptr<std::atomic<bool>>> inflight_;
};

} // namespace

void elurRegisterHttpModule() {
  elur::modules::registry().registerModule(
      std::make_unique<ElurHttpModule>());
}
