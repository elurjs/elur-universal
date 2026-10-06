// elurSkia.cpp — backend Skia (raster CPU) del nodo `canvas` con
// renderPolicy:"custom" (ADR-0123, §5.6). Reproduce el draw-list
// ADR-0020 sobre un Bitmap ARGB_8888 vía libskia — el MISMO vocabulario
// que ElurCanvasView repite sobre android.graphics.Canvas; cambia la
// superficie, no el contrato.
//
// Wire (Kotlin → JNI): pools planos para no pagar JNI por elemento.
//   cmds  int[]   — por comando: [opcode][nInts][nFloats][nStrs]
//   ints  int[]   — flags has* + colores ARGB ya parseados
//   floats float[]— geometría en unidades lógicas (replay escala por density)
//   strs  String[]— path data (SVG d), text, align
// opcodes: 0 clear · 1 rect · 2 circle · 3 line · 4 path · 5 text
//          6 save · 7 restore · 8 translate · 9 rotate · 10 scale

#include <android/bitmap.h>
#include <android/log.h>
#include <jni.h>
#include <math.h>
#include <string.h>

#include "include/core/SkBitmap.h"
#include "include/core/SkCanvas.h"
#include "include/core/SkFont.h"
#include "include/core/SkFontMgr.h"
#include "include/core/SkPaint.h"
#include "include/core/SkPath.h"
#include "include/core/SkRect.h"
#include "include/core/SkTypeface.h"
#include "include/ports/SkFontMgr_directory.h"
#include "include/utils/SkParsePath.h"

#define LOGI(...) __android_log_print(ANDROID_LOG_INFO, "ElurSkia", __VA_ARGS__)
#define LOGW(...) __android_log_print(ANDROID_LOG_WARN, "ElurSkia", __VA_ARGS__)

namespace {

// Cursor sobre los pools — cada comando consume nI/nF/nS según su opcode.
struct Pools {
  const jint *ints;
  jsize ni;
  const jfloat *flts;
  jsize nf;
  JNIEnv *env;
  jobjectArray strs;
  jsize ns;
  jsize i = 0, f = 0, s = 0;
  jint takeI() { return i < ni ? ints[i++] : 0; }
  jfloat takeF() { return f < nf ? flts[f++] : 0.f; }
  jstring takeS() {
    return s < ns ? (jstring)env->GetObjectArrayElement(strs, s++) : nullptr;
  }
};

void replay(SkCanvas &canvas, Pools &p, const jint *cmds, jsize nCmds,
            float density) {
  // ADR-0129: unidades lógicas como el layout (ADR-0120).
  canvas.scale(density, density);
  SkPaint paint;
  paint.setAntiAlias(true);
  // Roboto del sistema vía FontMgr de directorio — MakeDefault no existe
  // en m147a; fallback empty si /system/fonts no responde.
  static sk_sp<SkTypeface> face = []() -> sk_sp<SkTypeface> {
    sk_sp<SkFontMgr> mgr = SkFontMgr_New_Custom_Directory("/system/fonts/");
    if (mgr) {
      if (auto f = mgr->legacyMakeTypeface("Roboto", SkFontStyle::Normal()))
        return f;
      if (auto f = mgr->legacyMakeTypeface("sans-serif", SkFontStyle::Normal()))
        return f;
    }
    return SkTypeface::MakeEmpty();
  }();
  jsize ci = 0;
  while (ci + 3 <= nCmds) {
    jint op = cmds[ci++];
    jint nI = cmds[ci++];
    jint nF = cmds[ci++];
    jint nS = cmds[ci++];
    const jsize i0 = p.i, f0 = p.f, s0 = p.s;
    switch (op) {
    case 0: { // clear — ints: [hasColor, color]
      jint has = p.takeI();
      SkColor c = (SkColor)p.takeI();
      if (has)
        canvas.clear(c);
      else
        canvas.clear(SK_ColorTRANSPARENT);
      break;
    }
    case 1: { // rect — ints[hasF,fill,hasS,stroke] floats[x,y,w,h,r,lw]
      jint hasF = p.takeI();
      SkColor fill = (SkColor)p.takeI();
      jint hasS = p.takeI();
      SkColor stroke = (SkColor)p.takeI();
      float x = p.takeF(), y = p.takeF(), w = p.takeF(), h = p.takeF();
      float r = p.takeF(), lw = p.takeF();
      SkRect rect = SkRect::MakeXYWH(x, y, w, h);
      if (hasF) {
        paint.setStyle(SkPaint::kFill_Style);
        paint.setColor(fill);
        if (r > 0)
          canvas.drawRoundRect(rect, r, r, paint);
        else
          canvas.drawRect(rect, paint);
      }
      if (hasS) {
        paint.setStyle(SkPaint::kStroke_Style);
        paint.setColor(stroke);
        paint.setStrokeWidth(lw);
        if (r > 0)
          canvas.drawRoundRect(rect, r, r, paint);
        else
          canvas.drawRect(rect, paint);
        paint.setStyle(SkPaint::kFill_Style);
      }
      break;
    }
    case 2: { // circle — ints[hasF,fill,hasS,stroke] floats[x,y,r,lw]
      jint hasF = p.takeI();
      SkColor fill = (SkColor)p.takeI();
      jint hasS = p.takeI();
      SkColor stroke = (SkColor)p.takeI();
      float x = p.takeF(), y = p.takeF(), r = p.takeF(), lw = p.takeF();
      if (hasF) {
        paint.setStyle(SkPaint::kFill_Style);
        paint.setColor(fill);
        canvas.drawCircle(x, y, r, paint);
      }
      if (hasS) {
        paint.setStyle(SkPaint::kStroke_Style);
        paint.setColor(stroke);
        paint.setStrokeWidth(lw);
        canvas.drawCircle(x, y, r, paint);
        paint.setStyle(SkPaint::kFill_Style);
      }
      break;
    }
    case 3: { // line — ints[stroke] floats[x1,y1,x2,y2,lw]
      SkColor stroke = (SkColor)p.takeI();
      float x1 = p.takeF(), y1 = p.takeF(), x2 = p.takeF(), y2 = p.takeF();
      float lw = p.takeF();
      paint.setStyle(SkPaint::kStroke_Style);
      paint.setColor(stroke);
      paint.setStrokeWidth(lw);
      canvas.drawLine(x1, y1, x2, y2, paint);
      paint.setStyle(SkPaint::kFill_Style);
      break;
    }
    case 4: { // path — ints[hasF,fill,hasS,stroke] floats[lw] strs[d]
      jint hasF = p.takeI();
      SkColor fill = (SkColor)p.takeI();
      jint hasS = p.takeI();
      SkColor stroke = (SkColor)p.takeI();
      float lw = p.takeF();
      jstring jd = p.takeS();
      SkPath path;
      if (jd) {
        const char *d = p.env->GetStringUTFChars(jd, nullptr);
        if (auto pp = SkParsePath::FromSVGString(d))
          path = *pp;
        p.env->ReleaseStringUTFChars(jd, d);
        p.env->DeleteLocalRef(jd);
      }
      if (hasF) {
        paint.setStyle(SkPaint::kFill_Style);
        paint.setColor(fill);
        canvas.drawPath(path, paint);
      }
      if (hasS) {
        paint.setStyle(SkPaint::kStroke_Style);
        paint.setColor(stroke);
        paint.setStrokeWidth(lw);
        canvas.drawPath(path, paint);
        paint.setStyle(SkPaint::kFill_Style);
      }
      break;
    }
    case 5: { // text — ints[color] floats[x,y,size] strs[text,align]
      SkColor color = (SkColor)p.takeI();
      float x = p.takeF(), y = p.takeF(), size = p.takeF();
      jstring jtext = p.takeS();
      jstring jalign = p.takeS();
      paint.setColor(color);
      SkFont font(face, size);
      font.setEdging(SkFont::Edging::kAntiAlias);
      if (jtext) {
        const char *t = p.env->GetStringUTFChars(jtext, nullptr);
        size_t len = strlen(t);
        float tx = x;
        if (jalign) {
          const char *a = p.env->GetStringUTFChars(jalign, nullptr);
          SkScalar w = font.measureText(t, len, SkTextEncoding::kUTF8);
          if (strcmp(a, "center") == 0)
            tx = x - w / 2.f;
          else if (strcmp(a, "right") == 0)
            tx = x - w;
          p.env->ReleaseStringUTFChars(jalign, a);
        }
        canvas.drawSimpleText(t, len, SkTextEncoding::kUTF8, tx, y, font,
                              paint);
        p.env->ReleaseStringUTFChars(jtext, t);
        p.env->DeleteLocalRef(jtext);
      }
      if (jalign)
        p.env->DeleteLocalRef(jalign);
      break;
    }
    case 6:
      canvas.save();
      break;
    case 7:
      canvas.restore();
      break;
    case 8: {
      float x = p.takeF(), y = p.takeF();
      canvas.translate(x, y);
      break;
    }
    case 9: {
      canvas.rotate(p.takeF());
      break;
    }
    case 10: {
      float x = p.takeF(), y = p.takeF();
      canvas.scale(x, y);
      break;
    }
    default:
      LOGW("replay: opcode desconocido %d", (int)op);
      break;
    }
    // Resincronía defensiva — un encoder corrupto no desborda pools.
    if (p.i - i0 > nI)
      p.i = i0 + nI;
    if (p.i > p.ni)
      p.i = p.ni;
    if (p.f - f0 > nF)
      p.f = f0 + nF;
    if (p.f > p.nf)
      p.f = p.nf;
    if (p.s - s0 > nS)
      p.s = s0 + nS;
    if (p.s > p.ns)
      p.s = p.ns;
  }
}

} // namespace

extern "C" JNIEXPORT jint JNICALL
Java_com_elur_universal_ElurSkiaCanvasView_nativeDraw(
    JNIEnv *env, jclass /*clazz*/, jobject bitmap, jintArray cmds,
    jfloatArray flts, jintArray ints, jobjectArray strs, jfloat density) {
  AndroidBitmapInfo info;
  if (AndroidBitmap_getInfo(env, bitmap, &info) !=
          ANDROID_BITMAP_RESULT_SUCCESS ||
      info.format != ANDROID_BITMAP_FORMAT_RGBA_8888) {
    return -1;
  }
  void *pixels = nullptr;
  if (AndroidBitmap_lockPixels(env, bitmap, &pixels) !=
      ANDROID_BITMAP_RESULT_SUCCESS) {
    return -2;
  }
  SkImageInfo si = SkImageInfo::MakeN32Premul(info.width, info.height);
  SkBitmap bm;
  bm.installPixels(si, pixels, info.stride);
  SkCanvas canvas(bm);

  Pools p;
  p.env = env;
  p.strs = strs;
  p.ns = strs ? env->GetArrayLength(strs) : 0;
  p.ni = env->GetArrayLength(ints);
  p.nf = env->GetArrayLength(flts);
  p.ints = env->GetIntArrayElements(ints, nullptr);
  p.flts = env->GetFloatArrayElements(flts, nullptr);
  jint *c = env->GetIntArrayElements(cmds, nullptr);
  jsize nc = env->GetArrayLength(cmds);

  replay(canvas, p, c, nc, density);

  env->ReleaseIntArrayElements(cmds, c, JNI_ABORT);
  env->ReleaseIntArrayElements(ints, (jint *)p.ints, JNI_ABORT);
  env->ReleaseFloatArrayElements(flts, (jfloat *)p.flts, JNI_ABORT);
  AndroidBitmap_unlockPixels(env, bitmap);
  return 0;
}
