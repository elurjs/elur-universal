// elur_location_module.cpp — binding Linux del módulo "location"
// (@elurjs/location, ADR-0076). Port de ElurLocationModule.kt:
// comando "locate" → {lat,lng,accuracy} — una sola lectura.
//
// Backend: GeoClue2 por D-Bus de SISTEMA (org.freedesktop.GeoClue2) —
// la fuente canónica de escritorio (GNOME la autoriza vía agente).
// Cadena async (el hilo GTK nunca se bloquea):
//   Manager.GetClient → DesktopId → Client.Start → PropertiesChanged
//   (Location != '/') → leer org.freedesktop.GeoClue2.Location → Stop.
// Errores: servicio ausente → "unavailable"; autorización denegada →
// "permission_denied"; sin fix tras TIMEOUT → "unavailable".
// DesktopId "elur" — el agente GeoClue decide autorización (no hay
// runtime-prompt; permission.request del registry devuelve granted).

#include "targets/linux/src/elur_modules.h"
#include <gio/gio.h>
#include <string>
#include <unordered_map>

namespace {

using namespace elur::modules;

// La primera consulta a la base MLS/beaconDB puede tardar >10s en
// resolver; el error de timeout queda como "unavailable" declarado.
constexpr int LOCATE_TIMEOUT_MS = 20000;

struct LocateReq {
  Reply reply;
  GCancellable *cancellable = nullptr;
  GDBusConnection *bus = nullptr;
  std::string clientPath;
  guint signalId = 0;
  guint timeoutId = 0;
  int callId = 0;
  bool replied = false;
};

std::unordered_map<int, LocateReq *> g_pending;

void finishReq(LocateReq *r, bool ok, const std::string &json) {
  if (r->replied)
    return;
  r->replied = true;
  if (r->signalId && r->bus)
    g_dbus_connection_signal_unsubscribe(r->bus, r->signalId);
  if (r->timeoutId)
    g_source_remove(r->timeoutId);
  if (!r->clientPath.empty() && r->bus)
    g_dbus_connection_call(
        r->bus, "org.freedesktop.GeoClue2", r->clientPath.c_str(),
        "org.freedesktop.GeoClue2.Client", "Stop", nullptr, nullptr,
        G_DBUS_CALL_FLAGS_NONE, 2000, nullptr, nullptr, nullptr);
  if (r->cancellable)
    g_object_unref(r->cancellable);
  if (r->bus)
    g_object_unref(r->bus);
  g_pending.erase(r->callId);
  Reply reply = std::move(r->reply);
  delete r;
  reply(ok, json);
}

void finishErr(LocateReq *r, const char *code, const std::string &msg) {
  finishReq(r, false,
            "{\"code\":" + jsonQuote(code) + ",\"message\":" + jsonQuote(msg) +
                "}");
}

GError *callErr(GAsyncResult *res, GObject *src) {
  GError *e = nullptr;
  g_dbus_connection_call_finish(G_DBUS_CONNECTION(src), res, &e);
  return e;
}

gboolean onTimeout(gpointer data) {
  auto *r = static_cast<LocateReq *>(data);
  r->timeoutId = 0;
  finishErr(r, "unavailable", "sin fix de ubicación (timeout)");
  return G_SOURCE_REMOVE;
}

// Paso final: leer lat/lng/accuracy del objeto Location.
void onLocationProps(GObject *src, GAsyncResult *res, gpointer data) {
  auto *r = static_cast<LocateReq *>(data);
  GError *e = nullptr;
  GVariant *v = g_dbus_connection_call_finish(G_DBUS_CONNECTION(src), res, &e);
  if (e) {
    finishErr(r, "unavailable", e->message);
    g_error_free(e);
    return;
  }
  double lat = 0, lng = 0, acc = 0;
  GVariant *dict = nullptr;
  g_variant_get(v, "(@a{sv})", &dict);
  GVariantIter it;
  g_variant_iter_init(&it, dict);
  const gchar *key = nullptr;
  GVariant *val = nullptr;
  while (g_variant_iter_loop(&it, "{sv}", &key, &val)) {
    if (g_str_equal(key, "Latitude"))
      lat = g_variant_get_double(val);
    else if (g_str_equal(key, "Longitude"))
      lng = g_variant_get_double(val);
    else if (g_str_equal(key, "Accuracy"))
      acc = g_variant_get_double(val);
  }
  g_variant_unref(dict);
  g_variant_unref(v);
  char buf[160];
  snprintf(buf, sizeof(buf), "{\"lat\":%.7f,\"lng\":%.7f,\"accuracy\":%.1f}",
           lat, lng, acc);
  finishReq(r, true, buf);
}

void readLocation(LocateReq *r, const char *locPath) {
  g_dbus_connection_call(
      r->bus, "org.freedesktop.GeoClue2", locPath,
      "org.freedesktop.DBus.Properties", "GetAll",
      g_variant_new("(s)", "org.freedesktop.GeoClue2.Location"),
      G_VARIANT_TYPE("(a{sv})"), G_DBUS_CALL_FLAGS_NONE, 4000, r->cancellable,
      onLocationProps, r);
}

void onPropsChanged(GDBusConnection *, const gchar *, const gchar *,
                    const gchar *, const gchar *, GVariant *params,
                    gpointer data) {
  auto *r = static_cast<LocateReq *>(data);
  const gchar *iface = nullptr;
  GVariant *changed = nullptr;
  g_variant_get(params, "(&s@a{sv}*)", &iface, &changed, nullptr);
  if (g_str_equal(iface, "org.freedesktop.GeoClue2.Client")) {
    GVariant *loc =
        g_variant_lookup_value(changed, "Location", G_VARIANT_TYPE_OBJECT_PATH);
    if (loc) {
      const gchar *p = g_variant_get_string(loc, nullptr);
      if (p && strcmp(p, "/") != 0)
        readLocation(r, p);
      g_variant_unref(loc);
    }
  }
  g_variant_unref(changed);
}

void onStarted(GObject *src, GAsyncResult *res, gpointer data) {
  auto *r = static_cast<LocateReq *>(data);
  GError *e = callErr(res, src);
  if (e) {
    finishErr(r,
              g_dbus_error_is_remote_error(e) &&
                      strstr(e->message, "AccessDenied")
                  ? "permission_denied"
                  : "unavailable",
              e->message);
    g_error_free(e);
    return;
  }
}

void onDesktopId(GObject *src, GAsyncResult *res, gpointer data) {
  auto *r = static_cast<LocateReq *>(data);
  GError *e = callErr(res, src);
  if (e) {
    finishErr(r, "unavailable", e->message);
    g_error_free(e);
    return;
  }
  // Suscripción a Location + Start.
  r->signalId = g_dbus_connection_signal_subscribe(
      r->bus, "org.freedesktop.GeoClue2", "org.freedesktop.DBus.Properties",
      "PropertiesChanged", r->clientPath.c_str(), nullptr,
      G_DBUS_SIGNAL_FLAGS_NONE, onPropsChanged, r, nullptr);
  g_dbus_connection_call(
      r->bus, "org.freedesktop.GeoClue2", r->clientPath.c_str(),
      "org.freedesktop.GeoClue2.Client", "Start", nullptr, nullptr,
      G_DBUS_CALL_FLAGS_NONE, 5000, r->cancellable, onStarted, r);
  r->timeoutId = g_timeout_add(LOCATE_TIMEOUT_MS, onTimeout, r);
}

void onClient(GObject *src, GAsyncResult *res, gpointer data) {
  auto *r = static_cast<LocateReq *>(data);
  GError *e = nullptr;
  GVariant *v = g_dbus_connection_call_finish(G_DBUS_CONNECTION(src), res, &e);
  if (e) {
    finishErr(r, "unavailable", e->message);
    g_error_free(e);
    return;
  }
  const gchar *path = nullptr;
  g_variant_get(v, "(&o)", &path);
  r->clientPath = path;
  g_variant_unref(v);
  // Accuracy CITY (4) — el permiso declarado es coarse-location; EXACT
  // esperaría GPS y no daría fix en escritorio sin antena.
  g_dbus_connection_call(
      r->bus, "org.freedesktop.GeoClue2", path,
      "org.freedesktop.DBus.Properties", "Set",
      g_variant_new("(ssv)", "org.freedesktop.GeoClue2.Client",
                    "RequestedAccuracyLevel", g_variant_new_uint32(4)),
      nullptr, G_DBUS_CALL_FLAGS_NONE, 4000, nullptr, nullptr, nullptr);
  g_dbus_connection_call(
      r->bus, "org.freedesktop.GeoClue2", path,
      "org.freedesktop.DBus.Properties", "Set",
      g_variant_new("(ssv)", "org.freedesktop.GeoClue2.Client", "DesktopId",
                    g_variant_new_string("elur")),
      nullptr, G_DBUS_CALL_FLAGS_NONE, 4000, r->cancellable, onDesktopId, r);
}

void onBus(GObject *, GAsyncResult *res, gpointer data) {
  auto *r = static_cast<LocateReq *>(data);
  GError *e = nullptr;
  r->bus = g_bus_get_finish(res, &e);
  if (e) {
    finishErr(r, "unavailable", e->message);
    g_error_free(e);
    return;
  }
  g_dbus_connection_call(r->bus, "org.freedesktop.GeoClue2",
                         "/org/freedesktop/GeoClue2/Manager",
                         "org.freedesktop.GeoClue2.Manager", "GetClient",
                         nullptr, G_VARIANT_TYPE("(o)"), G_DBUS_CALL_FLAGS_NONE,
                         4000, r->cancellable, onClient, r);
}

class ElurLocationModule : public ElurModule {
public:
  std::string name() const override { return "location"; }

  const std::unordered_map<std::string, std::string> &
  permissions() const override {
    static const std::unordered_map<std::string, std::string> perms = {
        {"coarse-location", "geoclue"}};
    return perms;
  }

  void onCommand(int callId, const std::string &command, const std::string &,
                 Reply reply) override {
    if (command != "locate") {
      reply(false, "{\"code\":\"unknown_command\",\"message\":" +
                       jsonQuote("location." + command + " no declarado") +
                       "}");
      return;
    }
    auto *r = new LocateReq();
    r->callId = callId;
    r->reply = std::move(reply);
    r->cancellable = g_cancellable_new();
    g_pending[callId] = r;
    g_bus_get(G_BUS_TYPE_SYSTEM, r->cancellable, onBus, r);
  }

  void onCancel(int callId) override {
    auto it = g_pending.find(callId);
    if (it == g_pending.end())
      return;
    LocateReq *r = it->second;
    g_cancellable_cancel(r->cancellable);
    finishErr(r, "unavailable", "cancelado por el runtime");
  }
};

} // namespace

void elurjs_location_register() {
  elur::modules::registry().registerModule(
      std::make_unique<ElurLocationModule>());
}
