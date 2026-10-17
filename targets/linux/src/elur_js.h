// elur_js.h — lectura de JSValue (QuickJS-ng) compartida por los
// aplicadores del target Linux: get+toString+free sin leaks, int con
// default. Los aplicadores consumen el mismo stream {frame, ops}
// (flushOps/flush) — el decode es idéntico por renderer.
#pragma once

#include <quickjs.h>
#include <string>

namespace elur {

inline std::string jsStr(JSContext *ctx, JSValueConst v) {
  const char *s = JS_ToCString(ctx, v);
  std::string out = s ? s : "";
  if (s)
    JS_FreeCString(ctx, s);
  return out;
}

inline std::string jsGetStr(JSContext *ctx, JSValueConst o, const char *k) {
  JSValue v = JS_GetPropertyStr(ctx, o, k);
  std::string out = jsStr(ctx, v);
  JS_FreeValue(ctx, v);
  return out;
}

inline JSValue jsGet(JSContext *ctx, JSValueConst o, const char *k) {
  return JS_GetPropertyStr(ctx, o, k);
}

inline int jsInt(JSContext *ctx, JSValueConst o, const char *k,
                 int dflt = 0) {
  JSValue v = jsGet(ctx, o, k);
  int32_t out = dflt;
  JS_ToInt32(ctx, &out, v);
  JS_FreeValue(ctx, v);
  return out;
}

} // namespace elur
