// elur_realtime_module_win.cpp — módulo builtin "realtime" para Windows
// (ADR-0235 §A7): streaming SSE sobre WinHTTP en hilo worker con Last-Event-ID
// y cancelación cooperativa al cerrar o reiniciar sesión.

#include "elur_modules.h"

#include <windows.h>
#include <winhttp.h>

#include <atomic>
#include <map>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <utility>
#include <vector>

#pragma comment(lib, "winhttp.lib")

namespace {

std::wstring utf8ToWide(const std::string &s) {
  if (s.empty())
    return {};
  int n = MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), nullptr, 0);
  std::wstring out(n, L'\0');
  MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), out.data(), n);
  return out;
}

std::string stripCrlf(const std::string &s) {
  std::string out;
  out.reserve(s.size());
  for (char c : s) {
    if (c != '\r' && c != '\n') out.push_back(c);
  }
  return out;
}

constexpr size_t kMaxSseEventBytes = 4 * 1024 * 1024;

class ElurRealtimeModule : public elur::modules::ElurModule,
                           public elur::modules::ElurEventSource {
public:
  ~ElurRealtimeModule() override {
    ctx_->alive.store(false);
    closeAll();
  }

  std::string name() const override { return "realtime"; }

  void attachEmit(elur::modules::Emit emit) override {
    std::lock_guard<std::mutex> lk(ctx_->mu);
    ctx_->emit = std::move(emit);
  }

  void onSessionEnd() override { closeAll(); }

  void onCommand(int, const std::string &command, const std::string &argsJson,
                 elur::modules::Reply reply) override {
    elur::modules::Json args;
    elur::modules::jsonParse(argsJson, args);
    if (command == "open") {
      auto *u = args.get("url");
      std::string url = u ? u->asStr() : "";
      if (url.rfind("http://", 0) != 0 && url.rfind("https://", 0) != 0) {
        reply(false, "{\"code\":\"bad_args\",\"message\":\"url http(s) requerida\"}");
        return;
      }
      std::string lastId;
      if (auto *l = args.get("lastEventId"))
        lastId = stripCrlf(l->asStr());
      std::vector<std::pair<std::string, std::string>> extraHdrs;
      if (auto *h = args.get("headers"); h && h->kind == elur::modules::Json::Obj) {
        for (const auto &kv : h->obj) {
          std::string hk = stripCrlf(kv.first);
          std::string hv = stripCrlf(kv.second.asStr());
          if (!hk.empty()) extraHdrs.emplace_back(std::move(hk), std::move(hv));
        }
      }

      auto st = std::make_shared<StreamState>();
      {
        std::lock_guard<std::mutex> lk(ctx_->mu);
        st->id = "rt-" + std::to_string(++ctx_->seq);
        ctx_->streams[st->id] = st;
      }
      reply(true, "{\"streamId\":" + elur::modules::jsonQuote(st->id) + "}");
      auto sharedCtx = ctx_;
      std::thread([sharedCtx, st, url, lastId, extraHdrs = std::move(extraHdrs)]() {
        runSse(sharedCtx, st, url, lastId, extraHdrs);
      }).detach();
      return;
    }
    if (command == "close") {
      std::string sid;
      if (auto *s = args.get("streamId"))
        sid = s->asStr();
      std::shared_ptr<StreamState> st;
      {
        std::lock_guard<std::mutex> lk(ctx_->mu);
        auto it = ctx_->streams.find(sid);
        if (it != ctx_->streams.end()) {
          st = it->second;
          ctx_->streams.erase(it);
        }
      }
      if (st)
        st->stop();
      reply(true, "{\"ok\":true}");
      return;
    }
    reply(false, "{\"code\":\"unknown_command\"}");
  }

private:
  struct StreamState {
    std::string id;
    std::atomic<bool> stopped{false};
    std::mutex handleMu;
    HINTERNET hReq = nullptr;
    void stop() {
      stopped.store(true);
      std::lock_guard<std::mutex> lk(handleMu);
      if (hReq) {
        WinHttpCloseHandle(hReq);
        hReq = nullptr;
      }
    }
  };

  struct SharedCtx {
    std::atomic<bool> alive{true};
    std::mutex mu;
    int seq = 0;
    elur::modules::Emit emit;
    std::map<std::string, std::shared_ptr<StreamState>> streams;
  };

  static void emitSafe(const std::shared_ptr<SharedCtx> &ctx,
                       const std::string &event, const std::string &json) {
    if (!ctx->alive.load()) return;
    elur::modules::Emit fn;
    {
      std::lock_guard<std::mutex> lk(ctx->mu);
      fn = ctx->emit;
    }
    if (fn)
      fn(event, json);
  }

  void closeAll() {
    std::map<std::string, std::shared_ptr<StreamState>> copy;
    {
      std::lock_guard<std::mutex> lk(ctx_->mu);
      copy.swap(ctx_->streams);
    }
    for (auto &kv : copy)
      kv.second->stop();
  }

  static void runSse(const std::shared_ptr<SharedCtx> &ctx,
                     const std::shared_ptr<StreamState> &st,
                     const std::string &url,
                     const std::string &lastId,
                     const std::vector<std::pair<std::string, std::string>> &extraHdrs) {
    std::wstring wurl = utf8ToWide(url);
    URL_COMPONENTS uc{};
    uc.dwStructSize = sizeof(uc);
    wchar_t host[256] = {};
    wchar_t path[2048] = {};
    uc.lpszHostName = host;
    uc.dwHostNameLength = 256;
    uc.lpszUrlPath = path;
    uc.dwUrlPathLength = 2048;
    if (!WinHttpCrackUrl(wurl.c_str(), (DWORD)wurl.size(), 0, &uc)) {
      emitSafe(ctx, "error", "{\"streamId\":" + elur::modules::jsonQuote(st->id) +
                            ",\"message\":\"url inválida\"}");
      emitSafe(ctx, "closed", "{\"streamId\":" + elur::modules::jsonQuote(st->id) + "}");
      return;
    }
    HINTERNET hSess = WinHttpOpen(L"ElurRealtime/1.0",
                                  WINHTTP_ACCESS_TYPE_DEFAULT_PROXY,
                                  WINHTTP_NO_PROXY_NAME,
                                  WINHTTP_NO_PROXY_BYPASS, 0);
    HINTERNET hConn = hSess ? WinHttpConnect(hSess, host, uc.nPort, 0) : nullptr;
    DWORD flags = (uc.nScheme == INTERNET_SCHEME_HTTPS) ? WINHTTP_FLAG_SECURE : 0;
    HINTERNET hReq =
        hConn ? WinHttpOpenRequest(hConn, L"GET", path, nullptr,
                                   WINHTTP_NO_REFERER,
                                   WINHTTP_DEFAULT_ACCEPT_TYPES, flags)
              : nullptr;
    if (hReq) {
      {
        std::lock_guard<std::mutex> lk(st->handleMu);
        st->hReq = hReq;
      }
      std::wstring hdrs = L"Accept: text/event-stream\r\nCache-Control: no-cache\r\n";
      if (!lastId.empty())
        hdrs += L"Last-Event-ID: " + utf8ToWide(lastId) + L"\r\n";
      for (const auto &kv : extraHdrs) {
        hdrs += utf8ToWide(kv.first) + L": " + utf8ToWide(kv.second) + L"\r\n";
      }
      WinHttpAddRequestHeaders(hReq, hdrs.c_str(), (DWORD)hdrs.size(),
                               WINHTTP_ADDREQ_FLAG_ADD);
      if (WinHttpSendRequest(hReq, WINHTTP_NO_ADDITIONAL_HEADERS, 0,
                             WINHTTP_NO_REQUEST_DATA, 0, 0, 0) &&
          WinHttpReceiveResponse(hReq, nullptr)) {
        std::string buf;
        std::string evId;
        std::string evData;
        char chunk[4096];
        DWORD nRead = 0;
        while (!st->stopped.load() && ctx->alive.load() &&
               WinHttpReadData(hReq, chunk, sizeof(chunk), &nRead) && nRead > 0) {
          buf.append(chunk, nRead);
          if (buf.size() > kMaxSseEventBytes) {
            emitSafe(ctx, "error", "{\"streamId\":" + elur::modules::jsonQuote(st->id) +
                                       ",\"message\":\"evento SSE supera límite\"}");
            break;
          }
          size_t pos = 0;
          while ((pos = buf.find('\n')) != std::string::npos) {
            std::string line = buf.substr(0, pos);
            buf.erase(0, pos + 1);
            if (!line.empty() && line.back() == '\r')
              line.pop_back();
            if (line.empty()) {
              if (!evData.empty()) {
                emitSafe(ctx, "message",
                         "{\"streamId\":" + elur::modules::jsonQuote(st->id) +
                             ",\"id\":" + elur::modules::jsonQuote(evId) +
                             ",\"data\":" + elur::modules::jsonQuote(evData) + "}");
                evData.clear();
              }
            } else if (line.rfind("id:", 0) == 0) {
              evId = line.substr(3);
              while (!evId.empty() && evId.front() == ' ')
                evId.erase(evId.begin());
            } else if (line.rfind("data:", 0) == 0) {
              std::string d = line.substr(5);
              if (!d.empty() && d.front() == ' ')
                d.erase(d.begin());
              if (evData.size() + d.size() > kMaxSseEventBytes) {
                st->stop();
                break;
              }
              if (!evData.empty())
                evData.push_back('\n');
              evData += d;
            }
          }
        }
      } else if (!st->stopped.load()) {
        emitSafe(ctx, "error", "{\"streamId\":" + elur::modules::jsonQuote(st->id) +
                              ",\"message\":\"fallo WinHTTP SSE\"}");
      }
      st->stop();
    }
    if (hConn)
      WinHttpCloseHandle(hConn);
    if (hSess)
      WinHttpCloseHandle(hSess);
    {
      std::lock_guard<std::mutex> lk(ctx->mu);
      ctx->streams.erase(st->id);
    }
    emitSafe(ctx, "closed", "{\"streamId\":" + elur::modules::jsonQuote(st->id) + "}");
  }

  std::shared_ptr<SharedCtx> ctx_ = std::make_shared<SharedCtx>();
};

} // namespace

void elurRegisterRealtimeModule() {
  elur::modules::registry().registerModule(
      std::make_unique<ElurRealtimeModule>());
}
