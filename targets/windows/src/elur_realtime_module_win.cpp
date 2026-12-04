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

class ElurRealtimeModule : public elur::modules::ElurModule,
                           public elur::modules::ElurEventSource {
public:
  ~ElurRealtimeModule() override { closeAll(); }

  std::string name() const override { return "realtime"; }

  void attachEmit(elur::modules::Emit emit) override {
    std::lock_guard<std::mutex> lk(mu_);
    emit_ = std::move(emit);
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
        lastId = l->asStr();

      auto st = std::make_shared<StreamState>();
      {
        std::lock_guard<std::mutex> lk(mu_);
        st->id = "rt-" + std::to_string(++seq_);
        streams_[st->id] = st;
      }
      reply(true, "{\"streamId\":" + elur::modules::jsonQuote(st->id) + "}");
      std::thread([this, st, url, lastId]() {
        runSse(st, url, lastId);
      }).detach();
      return;
    }
    if (command == "close") {
      std::string sid;
      if (auto *s = args.get("streamId"))
        sid = s->asStr();
      std::shared_ptr<StreamState> st;
      {
        std::lock_guard<std::mutex> lk(mu_);
        auto it = streams_.find(sid);
        if (it != streams_.end()) {
          st = it->second;
          streams_.erase(it);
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

  void emitSafe(const std::string &event, const std::string &json) {
    elur::modules::Emit fn;
    {
      std::lock_guard<std::mutex> lk(mu_);
      fn = emit_;
    }
    if (fn)
      fn(event, json);
  }

  void closeAll() {
    std::map<std::string, std::shared_ptr<StreamState>> copy;
    {
      std::lock_guard<std::mutex> lk(mu_);
      copy.swap(streams_);
    }
    for (auto &kv : copy)
      kv.second->stop();
  }

  void runSse(const std::shared_ptr<StreamState> &st, const std::string &url,
              const std::string &lastId) {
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
      emitSafe("error", "{\"streamId\":" + elur::modules::jsonQuote(st->id) +
                            ",\"message\":\"url inválida\"}");
      emitSafe("closed", "{\"streamId\":" + elur::modules::jsonQuote(st->id) + "}");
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
        while (!st->stopped.load() &&
               WinHttpReadData(hReq, chunk, sizeof(chunk), &nRead) && nRead > 0) {
          buf.append(chunk, nRead);
          size_t pos = 0;
          while ((pos = buf.find('\n')) != std::string::npos) {
            std::string line = buf.substr(0, pos);
            buf.erase(0, pos + 1);
            if (!line.empty() && line.back() == '\r')
              line.pop_back();
            if (line.empty()) {
              if (!evData.empty()) {
                emitSafe("message",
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
              if (!evData.empty())
                evData.push_back('\n');
              evData += d;
            }
          }
        }
      } else if (!st->stopped.load()) {
        emitSafe("error", "{\"streamId\":" + elur::modules::jsonQuote(st->id) +
                              ",\"message\":\"fallo WinHTTP SSE\"}");
      }
      st->stop();
    }
    if (hConn)
      WinHttpCloseHandle(hConn);
    if (hSess)
      WinHttpCloseHandle(hSess);
    {
      std::lock_guard<std::mutex> lk(mu_);
      streams_.erase(st->id);
    }
    emitSafe("closed", "{\"streamId\":" + elur::modules::jsonQuote(st->id) + "}");
  }

  std::mutex mu_;
  int seq_ = 0;
  elur::modules::Emit emit_;
  std::map<std::string, std::shared_ptr<StreamState>> streams_;
};

} // namespace

void elurRegisterRealtimeModule() {
  elur::modules::registry().registerModule(
      std::make_unique<ElurRealtimeModule>());
}
