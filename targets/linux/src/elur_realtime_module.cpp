// elur_realtime_module.cpp — módulo builtin "realtime" para Linux (ADR-0235 §A7):
// streaming SSE persistente sobre libsoup-3.0 + GDataInputStream en el loop
// principal GLib (sin polling 400 ms, sin hilos extra, cancelación limpia vía
// GCancellable).

#include "elur_modules.h"

#include <gio/gio.h>
#include <glib.h>
#include <libsoup/soup.h>

#include <memory>
#include <string>
#include <unordered_map>

namespace {

class ElurRealtimeModule : public elur::modules::ElurModule,
                           public elur::modules::ElurEventSource {
public:
  ElurRealtimeModule() { session_ = soup_session_new(); }
  ~ElurRealtimeModule() override {
    closeAll();
    if (session_)
      g_object_unref(session_);
  }

  std::string name() const override { return "realtime"; }

  void attachEmit(elur::modules::Emit emit) override {
    emit_ = std::move(emit);
  }

  void onSessionEnd() override { closeAll(); }

  void onCommand(int, const std::string &command, const std::string &argsJson,
                 elur::modules::Reply reply) override {
    elur::modules::Json args;
    elur::modules::jsonParse(argsJson, args);
    if (command == "open") {
      const auto *u = args.get("url");
      std::string url = u ? u->asStr() : "";
      if (url.rfind("http://", 0) != 0 && url.rfind("https://", 0) != 0) {
        reply(false, "{\"code\":\"bad_args\",\"message\":\"url http(s) requerida\"}");
        return;
      }
      std::string lastId;
      if (const auto *l = args.get("lastEventId"))
        lastId = l->asStr();

      std::string sid = "rt-" + std::to_string(++seq_);
      auto st = std::make_unique<StreamState>();
      st->mod = this;
      st->id = sid;
      st->cancellable = g_cancellable_new();
      st->msg = soup_message_new("GET", url.c_str());
      if (!st->msg) {
        g_object_unref(st->cancellable);
        reply(false, "{\"code\":\"bad_args\",\"message\":\"url inválida\"}");
        return;
      }
      SoupMessageHeaders *hdrs = soup_message_get_request_headers(st->msg);
      soup_message_headers_replace(hdrs, "Accept", "text/event-stream");
      soup_message_headers_replace(hdrs, "Cache-Control", "no-cache");
      if (!lastId.empty()) {
        soup_message_headers_replace(hdrs, "Last-Event-ID", lastId.c_str());
      }
      StreamState *raw = st.get();
      streams_[sid] = std::move(st);

      reply(true, "{\"streamId\":" + elur::modules::jsonQuote(sid) + "}");
      soup_session_send_async(session_, raw->msg, G_PRIORITY_DEFAULT,
                              raw->cancellable, &ElurRealtimeModule::onSent,
                              raw);
      return;
    }
    if (command == "close") {
      std::string sid;
      if (const auto *s = args.get("streamId"))
        sid = s->asStr();
      closeStream(sid);
      reply(true, "{\"ok\":true}");
      return;
    }
    reply(false, "{\"code\":\"unknown_command\"}");
  }

private:
  struct StreamState {
    ElurRealtimeModule *mod = nullptr;
    std::string id;
    SoupMessage *msg = nullptr;
    GCancellable *cancellable = nullptr;
    GDataInputStream *reader = nullptr;
    std::string curEventId;
    std::string curData;
    bool closed = false;
  };

  void emitEvent(const std::string &event, const std::string &json) {
    if (emit_)
      emit_(event, json);
  }

  void closeStream(const std::string &sid) {
    auto it = streams_.find(sid);
    if (it == streams_.end())
      return;
    it->second->closed = true;
    if (it->second->cancellable)
      g_cancellable_cancel(it->second->cancellable);
  }

  void closeAll() {
    for (auto &kv : streams_) {
      kv.second->closed = true;
      if (kv.second->cancellable)
        g_cancellable_cancel(kv.second->cancellable);
    }
  }

  void finishStream(StreamState *st, const std::string &errMsg) {
    if (!errMsg.empty() && !st->closed) {
      emitEvent("error", "{\"streamId\":" + elur::modules::jsonQuote(st->id) +
                             ",\"message\":" + elur::modules::jsonQuote(errMsg) +
                             "}");
    }
    emitEvent("closed",
              "{\"streamId\":" + elur::modules::jsonQuote(st->id) + "}");
    if (st->reader) {
      g_object_unref(st->reader);
      st->reader = nullptr;
    }
    if (st->msg) {
      g_object_unref(st->msg);
      st->msg = nullptr;
    }
    if (st->cancellable) {
      g_object_unref(st->cancellable);
      st->cancellable = nullptr;
    }
    streams_.erase(st->id);
  }

  static void onSent(GObject *src, GAsyncResult *res, gpointer ud) {
    auto *st = static_cast<StreamState *>(ud);
    GError *err = nullptr;
    GInputStream *in =
        soup_session_send_finish(SOUP_SESSION(src), res, &err);
    if (!in || err) {
      std::string msg = err ? err->message : "fallo conectando SSE";
      if (err)
        g_error_free(err);
      st->mod->finishStream(st, msg);
      return;
    }
    guint code = soup_message_get_status(st->msg);
    if (code < 200 || code >= 300) {
      g_object_unref(in);
      st->mod->finishStream(st, "HTTP " + std::to_string(code));
      return;
    }
    st->reader = g_data_input_stream_new(in);
    g_data_input_stream_set_newline_type(
        st->reader, G_DATA_STREAM_NEWLINE_TYPE_ANY);
    g_object_unref(in);
    readNextLine(st);
  }

  static void readNextLine(StreamState *st) {
    g_data_input_stream_read_line_async(
        st->reader, G_PRIORITY_DEFAULT, st->cancellable,
        &ElurRealtimeModule::onLine, st);
  }

  static void onLine(GObject *src, GAsyncResult *res, gpointer ud) {
    auto *st = static_cast<StreamState *>(ud);
    GError *err = nullptr;
    gsize len = 0;
    char *rawLine = g_data_input_stream_read_line_finish(
        G_DATA_INPUT_STREAM(src), res, &len, &err);
    if (err) {
      std::string msg = err->message;
      g_error_free(err);
      st->mod->finishStream(st, msg);
      return;
    }
    if (!rawLine) {
      st->mod->finishStream(st, "");
      return;
    }
    std::string line(rawLine, len);
    g_free(rawLine);

    if (line.empty()) {
      if (!st->curData.empty()) {
        st->mod->emitEvent(
            "message",
            "{\"streamId\":" + elur::modules::jsonQuote(st->id) +
                ",\"id\":" + elur::modules::jsonQuote(st->curEventId) +
                ",\"data\":" + elur::modules::jsonQuote(st->curData) + "}");
        st->curData.clear();
      }
    } else if (line.rfind("id:", 0) == 0) {
      std::string v = line.substr(3);
      while (!v.empty() && v.front() == ' ')
        v.erase(v.begin());
      st->curEventId = v;
    } else if (line.rfind("data:", 0) == 0) {
      std::string v = line.substr(5);
      if (!v.empty() && v.front() == ' ')
        v.erase(v.begin());
      if (!st->curData.empty())
        st->curData.push_back('\n');
      st->curData += v;
    }
    if (!st->closed)
      readNextLine(st);
    else
      st->mod->finishStream(st, "");
  }

  SoupSession *session_ = nullptr;
  int seq_ = 0;
  elur::modules::Emit emit_;
  std::unordered_map<std::string, std::unique_ptr<StreamState>> streams_;
};

} // namespace

void elurRegisterRealtimeModule() {
  elur::modules::registry().registerModule(
      std::make_unique<ElurRealtimeModule>());
}
