#include "elur_skia_tree.h"

#include <algorithm>
#include <cctype>
#include <cmath>
#include <cstdio>
#include <cstdlib>

#include "include/core/SkFontMetrics.h"
#include "include/core/SkPaint.h"
#include "include/core/SkTypeface.h"
#if ELUR_SKIA_TEXT
#include "modules/skparagraph/include/ParagraphBuilder.h"
#include "modules/skparagraph/include/ParagraphStyle.h"
#include "modules/skparagraph/include/TextStyle.h"
#include "modules/skunicode/include/SkUnicode_icu.h"
#endif

namespace elur::skia {
#if ELUR_SKIA_TEXT
namespace tl = ::skia::textlayout;
#endif

// ── Colores ──────────────────────────────────────────────────────
// El wire trae cadenas CSS ("#rrggbb[aa]", "rgb()", "rgba()",
// nombres). El host GTK se las pasa a Pango/CSS; aquí se parsean a
// SkColor — mismo vocabulario de entrada.
static bool hexNibble(char c, uint8_t &v) {
  if (c >= '0' && c <= '9') {
    v = c - '0';
    return true;
  }
  if (c >= 'a' && c <= 'f') {
    v = c - 'a' + 10;
    return true;
  }
  if (c >= 'A' && c <= 'F') {
    v = c - 'A' + 10;
    return true;
  }
  return false;
}

static bool parseColor(const std::string &s, SkColor &out) {
  if (s.empty())
    return false;
  if (s[0] == '#') {
    std::string h = s.substr(1);
    auto byte = [&](size_t i, uint8_t &b) {
      uint8_t hi, lo;
      if (!hexNibble(h[i], hi) || !hexNibble(h[i + 1], lo))
        return false;
      b = (hi << 4) | lo;
      return true;
    };
    uint8_t r, g, b, a = 0xff;
    if (h.size() == 3 || h.size() == 4) {
      uint8_t rr, gg, bb, aa = 0xff;
      if (!hexNibble(h[0], rr) || !hexNibble(h[1], gg) || !hexNibble(h[2], bb))
        return false;
      if (h.size() == 4 && !hexNibble(h[3], aa))
        return false;
      r = rr * 17;
      g = gg * 17;
      b = bb * 17;
      a = aa * 17;
    } else if (h.size() == 6 || h.size() == 8) {
      if (!byte(0, r) || !byte(2, g) || !byte(4, b))
        return false;
      if (h.size() == 8 && !byte(6, a))
        return false;
    } else
      return false;
    out = SkColorSetARGB(a, r, g, b);
    return true;
  }
  if (s.rfind("rgb", 0) == 0) {
    // rgb(r,g,b) / rgba(r,g,b,a) — floats separados por coma (el wire
    // emite punto decimal: locale C en todos los hosts).
    auto open = s.find('(');
    if (open == std::string::npos)
      return false;
    std::string body = s.substr(open + 1, s.rfind(')') - open - 1);
    float ch[4] = {0, 0, 0, 1};
    int i = 0;
    char *p = body.data(), *end = nullptr;
    while (i < 4 && *p) {
      ch[i++] = strtof(p, &end);
      if (end == p)
        break;
      p = end;
      while (*p == ' ' || *p == ',')
        p++;
    }
    if (i < 3)
      return false;
    auto clamp255 = [](float v) {
      return (uint8_t)std::lround(std::fmax(0.f, std::fmin(255.f, v)));
    };
    out = SkColorSetARGB(
        (uint8_t)std::lround(std::fmax(0.f, std::fmin(1.f, ch[3])) * 255.f),
        clamp255(ch[0]), clamp255(ch[1]), clamp255(ch[2]));
    return true;
  }
  // Subset de nombres CSS — la tabla completa la resuelve CSS en el
  // host views; aquí bastan los literales del vocabulario Elur.
  static const std::pair<const char *, SkColor> NAMED[] = {
      {"transparent", SK_ColorTRANSPARENT},
      {"black", SK_ColorBLACK},
      {"white", SK_ColorWHITE},
      {"red", 0xffff0000},
      {"green", 0xff008000},
      {"blue", 0xff0000ff},
      {"yellow", 0xffffff00},
      {"orange", 0xffffa500},
      {"purple", 0xff800080},
      {"pink", 0xffffc0cb},
      {"brown", 0xffa52a2a},
      {"gray", 0xff808080},
      {"grey", 0xff808080},
      {"lightgray", 0xffd3d3d3},
      {"lightgrey", 0xffd3d3d3},
      {"darkgray", 0xffa9a9a9},
      {"darkgrey", 0xffa9a9a9},
      {"cyan", 0xff00ffff},
      {"magenta", 0xffff00ff},
  };
  for (auto &kv : NAMED)
    if (s == kv.first) {
      out = kv.second;
      return true;
    }
  return false;
}

static bool visualNum(const SkiaNode &n, const char *k, double &out) {
  auto it = n.visual.find(k);
  if (it == n.visual.end())
    return false;
  out = strtod(it->second.c_str(), nullptr);
  return true;
}

// ── Tree ─────────────────────────────────────────────────────────

void SkiaTree::setFontMgr(sk_sp<SkFontMgr> fm) { fontMgr_ = std::move(fm); }

void SkiaTree::createNode(int id, const std::string &type) {
  SkiaNode n;
  n.id = id;
  n.type = type;
  if (type == "scroll" || type == "scroll-view")
    n.overflowClip = true; // el contenido nunca dibuja fuera del viewport
  nodes[id] = std::move(n);
}

void SkiaTree::updateText(int id, const std::string &value) {
  auto it = nodes.find(id);
  if (it == nodes.end())
    return;
  SkiaNode &n = it->second;
  if (n.absorbedBy) {
    auto pi = nodes.find(n.absorbedBy);
    if (pi != nodes.end())
      pi->second.absorbedText = value;
  }
  n.text = value;
}

// erase-if-present: find() devuelve end() cuando el id no está —
// erase(end()) es UB (corrompe _M_finish en libstdc++ ≥13).
static void eraseId(std::vector<int> &v, int id) {
  auto it = std::find(v.begin(), v.end(), id);
  if (it != v.end())
    v.erase(it);
}

static bool isTransformKey(const std::string &k) {
  return k == "translateX" || k == "translateY" || k == "scaleX" ||
         k == "scaleY" || k == "rotate";
}

bool SkiaTree::setStyle(int id, const std::string &key, bool isNum, double num,
                        const std::string &str) {
  auto it = nodes.find(id);
  if (it == nodes.end())
    return true;
  SkiaNode &n = it->second;

  // Texto absorbido por un button: su tipografía y color pintan en el
  // label del padre (paridad forwardTextStyle del carril views —
  // BUTTON_TEXT_KEYS). El resto de keys quedan en el hijo.
  if (n.absorbedBy) {
    static const char *TEXT_KEYS[] = {
        "color",     "fontSize",      "fontWeight",     "fontFamily",
        "fontStyle", "letterSpacing", "textDecoration", "lineHeight",
    };
    for (const char *k : TEXT_KEYS)
      if (key == k)
        return setStyle(n.absorbedBy, key, isNum, num, str);
  }

  if (key.rfind("padding", 0) == 0) {
    if (isNum)
      n.padVals[key] = (float)num;
    else
      n.padVals.erase(key);
    auto pv = [&](const char *k) -> float {
      auto i = n.padVals.find(k);
      return i == n.padVals.end() ? NAN : i->second;
    };
    auto orf = [](float a, float b) { return a == a ? a : b; };
    float all = orf(pv("padding"), 0);
    float inl = orf(pv("paddingInline"), all);
    float blk = orf(pv("paddingBlock"), all);
    float start = orf(pv("paddingInlineStart"), inl);
    float end = orf(pv("paddingInlineEnd"), inl);
    n.padL = orf(pv("paddingLeft"), rtl_ ? end : start);
    n.padR = orf(pv("paddingRight"), rtl_ ? start : end);
    n.padT = orf(pv("paddingTop"), orf(pv("paddingBlockStart"), blk));
    n.padB = orf(pv("paddingBottom"), orf(pv("paddingBlockEnd"), blk));
    return true;
  }

  if (isTransformKey(key)) {
    if (isNum)
      n.transform[key] = num;
    else
      n.transform.erase(key);
    return true;
  }

  if (key == "opacity") {
    n.opacity =
        isNum ? num : (str.empty() ? 1.0 : strtod(str.c_str(), nullptr));
    return true;
  }
  if (key == "display") {
    n.displayNone = (!isNum && str == "none");
    return true;
  }
  if (key == "textAlign") {
    n.textAlign = str;
    return true;
  }
  if (key == "lineHeight" && isNum) {
    n.lineHeight = (float)num;
    return true;
  }
  if (key == "fontSize" && isNum) {
    n.fontSizePx = (float)num;
    // cae además a visual — el paintText lo lee de fontSizePx, pero
    // conservarlo en visual mantiene la misma tabla de claves.
  }
  if (key == "overflow") {
    if (str == "hidden" || str == "scroll" || str == "auto")
      n.overflowClip = true;
    else if (str == "visible")
      n.overflowClip = (n.type == "scroll" || n.type == "scroll-view");
    return true;
  }

  static const char *VISUAL[] = {
      "backgroundColor", "color",         "borderRadius",   "borderColor",
      "borderStyle",     "fontSize",      "fontWeight",     "fontFamily",
      "fontStyle",       "letterSpacing", "textDecoration",
  };
  bool isVisual = false;
  for (const char *k : VISUAL)
    if (key == k)
      isVisual = true;
  if (key.rfind("border", 0) == 0 && key.size() > 6 &&
      (key.compare(key.size() - 5, 5, "Color") == 0 ||
       key.compare(key.size() - 5, 5, "Width") == 0 ||
       key.compare(key.size() - 5, 5, "Style") == 0))
    isVisual = true;
  if (!isVisual)
    return false;

  if (isNum) {
    char b[40];
    snprintf(b, sizeof(b), "%.10g", num);
    n.visual[key] = b;
  } else if (!str.empty()) {
    n.visual[key] = str;
  } else {
    n.visual.erase(key);
  }
  return true;
}

void SkiaTree::setProp(int id, const std::string &key,
                       const std::string &flat) {
  auto it = nodes.find(id);
  if (it == nodes.end())
    return;
  if (flat.empty())
    it->second.props.erase(key);
  else
    it->second.props[key] = flat;
  // scrollTop/scrollLeft programáticos — paridad adjustment del host
  // views (suppressSignal: el setter no re-emite `scroll`).
  if (key == "scrollTop" && !flat.empty())
    setScroll(id, it->second.scrollX, strtof(flat.c_str(), nullptr));
  else if (key == "scrollLeft" && !flat.empty())
    setScroll(id, strtof(flat.c_str(), nullptr), it->second.scrollY);
}

void SkiaTree::insertChild(int parentId, int childId, int index) {
  auto ci = nodes.find(childId);
  if (ci == nodes.end())
    return;
  SkiaNode &child = ci->second;
  auto pi = nodes.find(parentId);
  if (pi == nodes.end()) {
    // Sin padre en el mapa → raíz (surfaceOf del host cae al root).
    child.parent = 0;
    eraseId(roots, childId);
    roots.insert(roots.begin() +
                     (index <= (int)roots.size() ? index : (int)roots.size()),
                 childId);
    return;
  }
  SkiaNode &parent = pi->second;
  child.parent = parentId;
  // paridad yoga mirror: button absorbe todo hijo; un reparent fuera
  // del button debe limpiar la absorción previa.
  child.absorbedBy = parent.type == "button" ? parentId : 0;
  auto &sib = parent.children;
  eraseId(sib, childId);
  sib.insert(sib.begin() + (index <= (int)sib.size() ? index : (int)sib.size()),
             childId);
  if (child.absorbedBy) {
    parent.absorbedText = child.text;
  }
}

void SkiaTree::removeChild(int parentId, int childId) {
  auto ci = nodes.find(childId);
  if (ci != nodes.end()) {
    ci->second.parent = 0;
    ci->second.absorbedBy = 0;
  }
  auto pi = nodes.find(parentId);
  if (pi != nodes.end()) {
    auto &sib = pi->second.children;
    eraseId(sib, childId);
    if (pi->second.type == "button")
      pi->second.absorbedText.clear();
  } else {
    eraseId(roots, childId);
  }
}

void SkiaTree::moveChild(int parentId, int childId, int index) {
  removeChild(parentId, childId);
  insertChild(parentId, childId, index);
}

void SkiaTree::deleteNode(int id) {
  auto it = nodes.find(id);
  if (it == nodes.end())
    return;
  int parent = it->second.parent;
  if (parent) {
    auto pi = nodes.find(parent);
    if (pi != nodes.end()) {
      auto &sib = pi->second.children;
      eraseId(sib, id);
    }
  }
  // Saca el sub-árbol — el host GTK destruye widgets; aquí basta el
  // mapa (sin overlays: exit-anim es fase posterior, declarado).
  std::vector<int> stack(it->second.children.begin(),
                         it->second.children.end());
  while (!stack.empty()) {
    int c = stack.back();
    stack.pop_back();
    auto cn = nodes.find(c);
    if (cn != nodes.end()) {
      stack.insert(stack.end(), cn->second.children.begin(),
                   cn->second.children.end());
      nodes.erase(cn);
    }
  }
  eraseId(roots, id);
  nodes.erase(it);
}

void SkiaTree::attachEvent(int id, const std::string &event,
                           const std::string &handler, bool continuous,
                           const std::string &payload) {
  auto it = nodes.find(id);
  if (it == nodes.end())
    return;
  it->second.events[event] = SkiaBind{handler, continuous, payload};
}

void SkiaTree::detachEvent(int id, const std::string &event) {
  auto it = nodes.find(id);
  if (it != nodes.end())
    it->second.events.erase(event);
}

void SkiaTree::resetNode(int id) {
  // ADR-0057: reset de estado efímero al rebind del pool — scroll a
  // origen como hace el host views (gtk_adjustment_set_value 0).
  auto it = nodes.find(id);
  if (it == nodes.end())
    return;
  SkiaNode &n = it->second;
  if (n.type == "scroll" || n.type == "scroll-view") {
    n.scrollX = 0;
    n.scrollY = 0;
  }
}

void SkiaTree::setRect(int id, float x, float y, float w, float h) {
  auto it = nodes.find(id);
  if (it == nodes.end())
    return;
  it->second.rx = x;
  it->second.ry = y;
  it->second.rw = w;
  it->second.rh = h;
  it->second.hasRect = true;
}

// ── Fuente ───────────────────────────────────────────────────────

SkFont SkiaTree::fontFor(const SkiaNode &n) const {
  float fs = n.fontSizePx > 0 ? n.fontSizePx : 14.f; // base GTK ~14
  fs *= (float)fontScale_;
  int weight = 400;
  if (auto it = n.visual.find("fontWeight"); it != n.visual.end()) {
    const std::string &w = it->second;
    weight = w == "bold"     ? 700
             : w == "normal" ? 400
                             : (int)strtol(w.c_str(), nullptr, 10);
    if (weight <= 0)
      weight = 400;
  }
  bool italic = false;
  if (auto it = n.visual.find("fontStyle"); it != n.visual.end())
    italic = it->second == "italic";
  SkFontStyle style(weight, SkFontStyle::kNormal_Width,
                    italic ? SkFontStyle::kItalic_Slant
                           : SkFontStyle::kUpright_Slant);
  sk_sp<SkTypeface> tf;
  if (fontMgr_) {
    std::string fam;
    if (auto it = n.visual.find("fontFamily"); it != n.visual.end()) {
      // Primera familia del stack CSS (la resolución de alias de
      // bundle ya quedó inyectada en fontconfig — ADR-0135).
      fam = it->second.substr(0, it->second.find(','));
      while (!fam.empty() &&
             (fam.front() == ' ' || fam.front() == '\'' || fam.front() == '"'))
        fam.erase(fam.begin());
      while (!fam.empty() &&
             (fam.back() == ' ' || fam.back() == '\'' || fam.back() == '"'))
        fam.pop_back();
    }
    tf = fontMgr_->legacyMakeTypeface(fam.empty() ? nullptr : fam.c_str(),
                                      style);
    if (!tf)
      tf = fontMgr_->legacyMakeTypeface(nullptr, style);
  }
  // Sin fontMgr inyectado no hay fuente — drawString con typeface
  // nulo no pinta (cap ausente → el glue reporta una vez).
  SkFont f(std::move(tf), fs);
  f.setEdging(SkFont::Edging::kAntiAlias);
  f.setSubpixel(true);
  return f;
}

float SkiaTree::lineHeightPx(const SkiaNode &n, const SkFont &f) const {
  if (n.lineHeight > 0 && n.fontSizePx > 0)
    return n.lineHeight * n.fontSizePx * (float)fontScale_;
  SkFontMetrics fm;
  f.getMetrics(&fm);
  return fm.fDescent - fm.fAscent + fm.fLeading;
}

#if ELUR_SKIA_TEXT
// Fase 3 — el bloque de texto completo pasa por SkParagraph: shaping
// harfbuzz (kerning/ligaduras), wrap UAX#14 + bidi reales via
// SkUnicodes::ICU (el provider Bidi tiene los flags UTF-8 sin
// implementar → abort en el shaper), align/dirección/maxLines del
// ParagraphStyle. La font resolution es la misma fontconfig que
// fontFor — la primera familia del stack CSS.
std::unique_ptr<tl::Paragraph> SkiaTree::paragraphFor(const SkiaNode &n,
                                                      const std::string &txt,
                                                      float layoutW,
                                                      double alpha) {
  if (!fontCol_) {
    fontCol_ = sk_make_sp<tl::FontCollection>();
    if (fontMgr_)
      fontCol_->setDefaultFontManager(fontMgr_);
    fontCol_->enableFontFallback();
  }
  tl::ParagraphStyle ps;
  auto di = n.props.find("dir");
  ps.setTextDirection(di != n.props.end() && di->second == "rtl"
                          ? tl::TextDirection::kRtl
                          : tl::TextDirection::kLtr);
  // textAlign explícito gana; sin él kStart — el lado lo resuelve dir
  // (paridad views: justify sin textAlign explícito).
  const std::string &al = n.textAlign;
  ps.setTextAlign(al == "center"    ? tl::TextAlign::kCenter
                  : al == "right"   ? tl::TextAlign::kRight
                  : al == "end"     ? tl::TextAlign::kEnd
                  : al == "left"    ? tl::TextAlign::kLeft
                  : al == "justify" ? tl::TextAlign::kJustify
                                    : tl::TextAlign::kStart);
  int maxLines = 0;
  if (auto it = n.props.find("numberOfLines"); it != n.props.end())
    maxLines = atoi(it->second.c_str());
  if (maxLines > 0) {
    ps.setMaxLines((size_t)maxLines);
    ps.setEllipsis(SkString("\xe2\x80\xa6")); // U+2026 — paridad "…" de Pango
  }
  tl::TextStyle ts;
  float fs = n.fontSizePx > 0 ? n.fontSizePx : 14.f;
  ts.setFontSize(fs * (float)fontScale_);
  int weight = 400;
  if (auto it = n.visual.find("fontWeight"); it != n.visual.end()) {
    const std::string &w = it->second;
    weight = w == "bold"     ? 700
             : w == "normal" ? 400
                             : (int)strtol(w.c_str(), nullptr, 10);
    if (weight <= 0)
      weight = 400;
  }
  bool italic = false;
  if (auto it = n.visual.find("fontStyle"); it != n.visual.end())
    italic = it->second == "italic";
  ts.setFontStyle(SkFontStyle(weight, SkFontStyle::kNormal_Width,
                              italic ? SkFontStyle::kItalic_Slant
                                     : SkFontStyle::kUpright_Slant));
  if (auto it = n.visual.find("fontFamily"); it != n.visual.end()) {
    std::string fam = it->second.substr(0, it->second.find(','));
    while (!fam.empty() &&
           (fam.front() == ' ' || fam.front() == '\'' || fam.front() == '"'))
      fam.erase(fam.begin());
    while (!fam.empty() &&
           (fam.back() == ' ' || fam.back() == '\'' || fam.back() == '"'))
      fam.pop_back();
    if (!fam.empty())
      ts.setFontFamilies({SkString(fam.c_str())});
  }
  SkColor col = 0xff111111; // color base del host (#111, BASE_CSS)
  if (auto it = n.visual.find("color"); it != n.visual.end())
    parseColor(it->second, col);
  ts.setColor(SkColorSetA(col, SkColorGetA(col) * alpha));
  int deco = tl::TextDecoration::kNoDecoration;
  if (auto it = n.visual.find("textDecoration"); it != n.visual.end()) {
    if (it->second.find("underline") != std::string::npos)
      deco |= tl::TextDecoration::kUnderline;
    if (it->second.find("line-through") != std::string::npos)
      deco |= tl::TextDecoration::kLineThrough;
  }
  ts.setDecoration((tl::TextDecoration)deco);
  if (n.lineHeight > 0) {
    ts.setHeight(n.lineHeight); // multiplicador unitless ADR-0140
    ts.setHeightOverride(true);
  }
  ps.setTextStyle(ts);
  static sk_sp<SkUnicode> uni = SkUnicodes::ICU::Make();
  auto b = tl::ParagraphBuilder::make(ps, fontCol_, uni);
  b->addText(txt.c_str(), txt.size());
  auto p = b->Build();
  p->layout(layoutW > 0 ? layoutW : SK_ScalarInfinity);
  return p;
}
#endif // ELUR_SKIA_TEXT

std::vector<std::string>
SkiaTree::wrapLines(const SkiaNode &n, const std::string &txt, float maxW) {
  // Wrap por palabras (paridad PANGO_WRAP_WORD_CHAR). maxW ≤ 0 = sin
  // wrap (una línea por \n). numberOfLines corta con "…" en la última.
  SkFont f = fontFor(n);
  auto width = [&](const std::string &s) {
    return f.measureText(s.data(), s.size(), SkTextEncoding::kUTF8);
  };
  std::vector<std::string> lines;
  size_t start = 0;
  while (start <= txt.size()) {
    size_t nl = txt.find('\n', start);
    std::string seg =
        txt.substr(start, nl == std::string::npos ? nl : nl - start);
    start = nl == std::string::npos ? txt.size() + 1 : nl + 1;
    if (maxW <= 0 || width(seg) <= maxW) {
      lines.push_back(std::move(seg));
      continue;
    }
    // Greedy por espacios; una palabra que no cabe sola se corta por
    // caracteres (word-char, paridad Pango).
    std::string cur;
    size_t i = 0;
    while (i <= seg.size()) {
      size_t sp = seg.find(' ', i);
      std::string word = seg.substr(i, sp == std::string::npos ? sp : sp - i);
      std::string cand = cur.empty() ? word : cur + " " + word;
      if (width(cand) <= maxW) {
        cur = std::move(cand);
      } else {
        if (!cur.empty())
          lines.push_back(cur);
        cur.clear();
        while (!word.empty() && width(word) > maxW) {
          size_t cut = word.size();
          while (cut > 1 && width(word.substr(0, cut)) > maxW)
            cut--;
          lines.push_back(word.substr(0, cut));
          word = word.substr(cut);
        }
        cur = word;
      }
      if (sp == std::string::npos)
        break;
      i = sp + 1;
    }
    if (!cur.empty())
      lines.push_back(cur);
  }
  int maxLines = 0;
  if (auto it = n.props.find("numberOfLines"); it != n.props.end())
    maxLines = atoi(it->second.c_str());
  if (maxLines > 0 && (int)lines.size() > maxLines) {
    lines.resize(maxLines);
    std::string &last = lines.back();
    while (last.size() > 1 && width(last + "…") > maxW)
      last.pop_back();
    last += "…";
  }
  return lines;
}

// ── Medida (hook del espejo Yoga) ────────────────────────────────

bool SkiaTree::isMeasuredLeaf(int id) const {
  auto it = nodes.find(id);
  if (it == nodes.end())
    return false;
  const std::string &t = it->second.type;
  // Mismo isLeafType del espejo Yoga + button absorbente. image/
  // switch/slider miden su caja natural (fase 0: sin intrínseco).
  return t == "text" || t == "text-input" || t == "button" || t == "image" ||
         t == "switch" || t == "slider";
}

void SkiaTree::measure(int id, float w, int wMode, float h, int hMode,
                       float &ow, float &oh) {
  ow = oh = 0;
  auto it = nodes.find(id);
  if (it == nodes.end())
    return;
  SkiaNode &n = it->second;
  if (!isMeasuredLeaf(id)) {
    ow = (wMode == 1) ? w : 0;
    oh = (hMode == 1) ? h : 0;
    return;
  }
  // Controles sin texto: intrínsecos del host real (setIntrinsics) +
  // padding — la caja la manda el layout si viene fija.
  if (n.type == "switch") {
    ow = (wMode == 1) ? w : swW_ + n.padL + n.padR;
    oh = (hMode == 1) ? h : swH_ + n.padT + n.padB;
    return;
  }
  if (n.type == "slider") {
    ow = (wMode == 1) ? w : slW_ + n.padL + n.padR;
    oh = (hMode == 1) ? h : slH_ + n.padT + n.padB;
    return;
  }
  if (n.type == "image") {
    // Natural de la imagen si ya se decodificó (paridad GtkPicture);
    // sin imagen la caja la da el layout/estilo.
    float iw = n.image ? (float)n.image->width() : 0;
    float ih = n.image ? (float)n.image->height() : 0;
    ow = (wMode == 1) ? w : (iw ? iw : 0) + n.padL + n.padR;
    oh = (hMode == 1) ? h : (ih ? ih : 0) + n.padT + n.padB;
    return;
  }
  std::string txt = n.type == "button" ? n.absorbedText : n.text;
  if (n.type == "text-input") {
    if (txt.empty())
      if (auto p = n.props.find("value"); p != n.props.end())
        txt = p->second;
    if (txt.empty()) {
      if (auto p = n.props.find("placeholder"); p != n.props.end())
        txt = p->second;
    }
    if (txt.empty())
      txt = " "; // caja de una línea — paridad GtkEntry
  }
  if (n.type == "text" && txt.empty()) {
    ow = oh = 0; // sin line-box — ADR-0154
    return;
  }
  float availW = (wMode == 0) ? -1.f : w - n.padL - n.padR;
#if ELUR_SKIA_TEXT
  auto para = paragraphFor(n, txt, availW);
  float fh = para->getHeight() + n.padT + n.padB;
  ow = (wMode == 1) ? w : para->getLongestLine() + n.padL + n.padR;
#else
  std::vector<std::string> lines = wrapLines(n, txt, availW);
  SkFont f = fontFor(n);
  float lw = 0;
  for (auto &l : lines) {
    float x = f.measureText(l.data(), l.size(), SkTextEncoding::kUTF8);
    if (x > lw)
      lw = x;
  }
  float lh = lineHeightPx(n, f);
  float fh = lines.size() * lh;
  ow = (wMode == 1) ? w : lw + n.padL + n.padR;
#endif
  if (wMode == 2 && ow > w)
    ow = w;
#if !ELUR_SKIA_TEXT
  fh += n.padT + n.padB;
#endif
  oh = (hMode == 1) ? h : (hMode == 2 && fh > h) ? h : fh;
}

float SkiaTree::baseline(int id, float w, float h) {
  (void)w;
  auto it = nodes.find(id);
  if (it == nodes.end())
    return h;
  SkiaNode &n = it->second;
  if (!isMeasuredLeaf(id))
    return h;
#if ELUR_SKIA_TEXT
  auto para = paragraphFor(n, n.text, n.rw - n.padL - n.padR);
  float block = para->getHeight();
  float top = n.padT + (h - n.padT - n.padB - block) / 2;
  return top + para->getAlphabeticBaseline();
#else
  SkFont f = fontFor(n);
  SkFontMetrics fm;
  f.getMetrics(&fm);
  float lh = lineHeightPx(n, f);
  std::vector<std::string> lines = wrapLines(n, n.text, n.rw - n.padL - n.padR);
  float block = lines.size() * lh;
  float top = n.padT + (h - n.padT - n.padB - block) / 2;
  return top + (lh - (fm.fDescent - fm.fAscent)) / 2 - fm.fAscent;
#endif
}

// ── Paint ────────────────────────────────────────────────────────

void SkiaTree::paint(SkCanvas &canvas) {
  for (int id : roots) {
    auto it = nodes.find(id);
    if (it != nodes.end())
      paintNode(canvas, it->second, 0, 0, 1.0);
  }
}

void SkiaTree::paintNode(SkCanvas &c, SkiaNode &n, float absX, float absY,
                         double parentAlpha) {
  if (n.displayNone || !n.hasRect || n.absorbedBy)
    return;
  float x = absX + n.rx, y = absY + n.ry;
  float w = n.rw, h = n.rh;
  double alpha = parentAlpha * n.opacity;
  if (alpha <= 0.004)
    return;

  SkAutoCanvasRestore restore(&c, true);
  bool hasTf = !n.transform.empty();
  if (n.opacity < 1.0 || hasTf) {
    // saveLayer para que la alpha aplique al sub-árbol completo —
    // paridad View.setAlpha / CSS opacity (compositing único).
    SkPaint lp;
    if (n.opacity < 1.0)
      lp.setAlphaf((float)n.opacity);
    c.saveLayer(SkRect::MakeXYWH(x, y, w, h), n.opacity < 1.0 ? &lp : nullptr);
    alpha = parentAlpha;
  }
  if (hasTf) {
    double tx = 0, ty = 0, sx = 1, sy = 1, rot = 0;
    for (auto &kv : n.transform) {
      if (kv.first == "translateX")
        tx = kv.second;
      else if (kv.first == "translateY")
        ty = kv.second;
      else if (kv.first == "scaleX")
        sx = kv.second;
      else if (kv.first == "scaleY")
        sy = kv.second;
      else if (kv.first == "rotate")
        rot = kv.second;
    }
    // CSS transform-origin: centro de la caja.
    c.translate(x + w / 2 + tx, y + h / 2 + ty);
    if (rot != 0)
      c.rotate(rot);
    if (sx != 1 || sy != 1)
      c.scale(sx, sy);
    c.translate(-(x + w / 2), -(y + h / 2));
  }

  double brd = 0;
  visualNum(n, "borderRadius", brd);
  SkRRect rr;
  if (brd > 0)
    rr.setRectXY(SkRect::MakeXYWH(x, y, w, h), (float)brd, (float)brd);

  paintBox(c, n, x, y, alpha);

  std::string txt = n.type == "button" ? n.absorbedText : n.text;
  if (n.type == "text-input" && txt.empty()) {
    if (auto p = n.props.find("value"); p != n.props.end())
      txt = p->second;
    if (txt.empty())
      if (auto p = n.props.find("placeholder"); p != n.props.end())
        txt = p->second;
  }
  // keyboard=password → máscara de bullets (paridad
  // gtk_entry_set_visibility(false) del carril views) — solo el
  // value real; el placeholder se muestra en claro.
  if (n.type == "text-input" && !txt.empty()) {
    auto k = n.props.find("keyboard");
    if (k == n.props.end())
      k = n.props.find("keyboardType");
    auto vp = n.props.find("value");
    if (k != n.props.end() && k->second == "password" && vp != n.props.end() &&
        vp->second == txt) {
      std::string mask;
      for (const char *p = txt.c_str(); *p;) {
        mask += "\xe2\x80\xa2"; // U+2022 BULLET por code point
        ++p;
        while ((*p & 0xc0) == 0x80)
          ++p; // continuación UTF-8
      }
      txt = mask;
    }
  }
  if (!txt.empty() &&
      (n.type == "text" || n.type == "button" || n.type == "text-input"))
    paintTextBlock(c, n, txt, x, y, w, h, alpha);

  if (n.type == "switch" || n.type == "slider")
    paintControl(c, n, x, y, alpha);
  if (n.type == "image" && n.image)
    paintImage(c, n, x, y, alpha);

  // Anillo de foco virtual (fase 2) — GTK4 dibuja un outline
  // accent-alpha a 1.5px del borde; el foco real lo lleva el glue.
  if (n.id == focusedId) {
    SkPaint fp;
    fp.setStyle(SkPaint::kStroke_Style);
    fp.setStrokeWidth(2);
    fp.setColor(0xcc3584e4); // accent Adwaita con alpha
    fp.setAntiAlias(true);
    c.drawRRect(
        SkRRect::MakeRectXY(SkRect::MakeXYWH(x - 1.5f, y - 1.5f, w + 3, h + 3),
                            brd > 0 ? (float)brd + 1.5f : 2.0f,
                            brd > 0 ? (float)brd + 1.5f : 2.0f),
        fp);
  }

  bool clip = n.overflowClip || n.type == "scroll" || n.type == "scroll-view";
  if (clip) {
    if (brd > 0)
      c.clipRRect(rr, true);
    else
      c.clipRect(SkRect::MakeXYWH(x, y, w, h), true);
    // Solo el translate del canvas: los hijos pintan en su rect de
    // contenido y el desplazamiento lo da la matriz — sumar el scroll
    // además a (x,y) lo cancelaría (bug: scroll visual = 0).
    c.translate(-n.scrollX, -n.scrollY);
  }
  for (int cid : n.children) {
    auto it = nodes.find(cid);
    if (it != nodes.end())
      paintNode(c, it->second, x, y, alpha);
  }
}

void SkiaTree::paintBox(SkCanvas &c, SkiaNode &n, float x, float y,
                        double alpha) {
  float w = n.rw, h = n.rh;
  SkColor bg;
  double brd = 0;
  visualNum(n, "borderRadius", brd);
  if (auto it = n.visual.find("backgroundColor");
      it != n.visual.end() && parseColor(it->second, bg)) {
    SkPaint p;
    p.setColor(SkColorSetA(bg, SkColorGetA(bg) * alpha));
    p.setAntiAlias(brd > 0);
    if (brd > 0)
      c.drawRRect(SkRRect::MakeRectXY(SkRect::MakeXYWH(x, y, w, h), brd, brd),
                  p);
    else
      c.drawRect(SkRect::MakeXYWH(x, y, w, h), p);
  }
  // Borde colapsado a shorthand — mismo criterio que applyVisualCss.
  double bw = 0;
  if (!visualNum(n, "borderWidth", bw)) {
    for (auto &kv : n.visual)
      if (kv.first.rfind("border", 0) == 0 && kv.first.size() > 6 &&
          kv.first.compare(kv.first.size() - 5, 5, "Width") == 0) {
        bw = strtod(kv.second.c_str(), nullptr);
        break;
      }
  }
  if (bw > 0) {
    SkColor bc = SK_ColorBLACK;
    if (auto it = n.visual.find("borderColor"); it != n.visual.end())
      parseColor(it->second, bc);
    SkPaint p;
    p.setColor(SkColorSetA(bc, SkColorGetA(bc) * alpha));
    p.setStyle(SkPaint::kStroke_Style);
    p.setStrokeWidth((float)bw);
    p.setAntiAlias(true);
    float inset = (float)bw / 2;
    if (brd > 0)
      c.drawRRect(SkRRect::MakeRectXY(
                      SkRect::MakeXYWH(x + inset, y + inset, w - bw, h - bw),
                      std::fmax(0.f, (float)brd - inset),
                      std::fmax(0.f, (float)brd - inset)),
                  p);
    else
      c.drawRect(SkRect::MakeXYWH(x + inset, y + inset, w - bw, h - bw), p);
  }
}

void SkiaTree::paintTextBlock(SkCanvas &c, SkiaNode &n, const std::string &txt,
                              float x, float y, float w, float h,
                              double alpha) {
  float innerW = w - n.padL - n.padR;
#if ELUR_SKIA_TEXT
  auto para = paragraphFor(n, txt, innerW, alpha);
  float block = para->getHeight();
  float top = y + n.padT + (h - n.padT - n.padB - block) / 2; // valign center
  para->paint(&c, x + n.padL, top);
#else
  SkFont f = fontFor(n);
  std::vector<std::string> lines = wrapLines(n, txt, innerW);
  if (lines.empty())
    return;
  float lh = lineHeightPx(n, f);
  SkFontMetrics fm;
  f.getMetrics(&fm);
  float block = lines.size() * lh;
  float top = y + n.padT + (h - n.padT - n.padB - block) / 2; // valign center
  SkColor col = 0xff111111; // color base del host (#111, BASE_CSS)
  if (auto it = n.visual.find("color"); it != n.visual.end())
    parseColor(it->second, col);
  SkPaint p;
  p.setColor(SkColorSetA(col, SkColorGetA(col) * alpha));
  p.setAntiAlias(true);
  bool underline = false, strike = false;
  if (auto it = n.visual.find("textDecoration"); it != n.visual.end()) {
    underline = it->second.find("underline") != std::string::npos;
    strike = it->second.find("line-through") != std::string::npos;
  }
  float baseTop = top + (lh - (fm.fDescent - fm.fAscent)) / 2 - fm.fAscent;
  // CSS dir ≈ text-align:start — el ink se alinea al borde start
  // (justify del carril views; un textAlign explícito gana).
  auto di = n.props.find("dir");
  const bool rtl = di != n.props.end() && di->second == "rtl";
  for (size_t i = 0; i < lines.size(); i++) {
    const std::string &l = lines[i];
    float lw = f.measureText(l.data(), l.size(), SkTextEncoding::kUTF8);
    float lx = x + n.padL;
    if (n.textAlign == "center")
      lx += (innerW - lw) / 2;
    else if (n.textAlign == "right" || n.textAlign == "end" ||
             (n.textAlign.empty() && rtl))
      lx += innerW - lw;
    float baseline = baseTop + i * lh;
    c.drawString(l.c_str(), lx, baseline, f, p);
    if (underline || strike) {
      SkPaint dp;
      dp.setColor(p.getColor());
      float ut = fm.fUnderlineThickness ? fm.fUnderlineThickness : lh * 0.06f;
      dp.setStrokeWidth(ut);
      float upos = fm.fUnderlinePosition ? fm.fUnderlinePosition : lh * 0.08f;
      float ly = underline ? baseline + upos : baseline + fm.fStrikeoutPosition;
      c.drawLine(lx, ly, lx + lw, ly, dp);
    }
  }
#endif
}

// Controles — paridad visual GTK4 simplificada (fase 1): switch =
// track redondeado + knob; slider = track + fill + knob. El gesto lo
// resuelve el glue (toggle / setAt), los valores viven en props
// (checked / progress / min / max) — mismas claves del aplicador
// views, sin op nueva.
void SkiaTree::paintControl(SkCanvas &c, SkiaNode &n, float x, float y,
                            double alpha) {
  float w = n.rw, h = n.rh;
  SkPaint p;
  p.setAntiAlias(true);
  SkColor accent = SkColorSetRGB(0x35, 0x84, 0xe4); // accent GNOME
  if (n.type == "switch") {
    bool on = false;
    if (auto it = n.props.find("checked"); it != n.props.end())
      on = it->second == "true" || it->second == "1";
    float r = h / 2;
    p.setColor(SkColorSetA(on ? accent : SkColorSetRGB(0x77, 0x76, 0x7b),
                           (unsigned)(255 * alpha)));
    c.drawRRect(SkRRect::MakeRectXY(SkRect::MakeXYWH(x, y, w, h), r, r), p);
    float kr = std::max(1.f, r - 2.f);
    float kx = on ? x + w - r : x + r;
    p.setColor(SkColorSetA(SK_ColorWHITE, (unsigned)(255 * alpha)));
    c.drawCircle(kx, y + r, kr, p);
    return;
  }
  // slider: track 4px centrado; fill [0..t] accent; knob blanco.
  float lo = 0, hi = 100, v = 0;
  if (auto it = n.props.find("min"); it != n.props.end())
    lo = strtof(it->second.c_str(), nullptr);
  if (auto it = n.props.find("max"); it != n.props.end())
    hi = strtof(it->second.c_str(), nullptr);
  if (auto it = n.props.find("progress"); it != n.props.end())
    v = strtof(it->second.c_str(), nullptr);
  if (hi <= lo)
    hi = lo + 1;
  float t = std::clamp((v - lo) / (hi - lo), 0.f, 1.f);
  float cy = y + h / 2;
  float th = std::min(4.f, h / 3);
  p.setColor(
      SkColorSetA(SkColorSetRGB(0x9a, 0x99, 0x96), (unsigned)(255 * alpha)));
  c.drawRRect(SkRRect::MakeRectXY(SkRect::MakeXYWH(x, cy - th / 2, w, th),
                                  th / 2, th / 2),
              p);
  p.setColor(SkColorSetA(accent, (unsigned)(255 * alpha)));
  c.drawRRect(SkRRect::MakeRectXY(SkRect::MakeXYWH(x, cy - th / 2, t * w, th),
                                  th / 2, th / 2),
              p);
  float kr = std::min(h / 2 - 1, 10.f);
  p.setColor(SkColorSetA(SK_ColorWHITE, (unsigned)(255 * alpha)));
  c.drawCircle(x + t * w, cy, std::max(2.f, kr), p);
}

void SkiaTree::paintImage(SkCanvas &c, SkiaNode &n, float x, float y,
                          double alpha) {
  if (!n.image)
    return;
  float w = n.rw - n.padL - n.padR, h = n.rh - n.padT - n.padB;
  if (w <= 0 || h <= 0)
    return;
  x += n.padL;
  y += n.padT;
  float iw = (float)n.image->width(), ih = (float)n.image->height();
  std::string fit = "cover"; // content-fit default del host views
  if (auto it = n.visual.find("objectFit"); it != n.visual.end())
    fit = it->second;
  SkRect dst = SkRect::MakeXYWH(x, y, w, h), src = SkRect::MakeIWH(iw, ih);
  if (fit == "contain" || fit == "cover") {
    float s =
        fit == "contain" ? std::min(w / iw, h / ih) : std::max(w / iw, h / ih);
    float dw = iw * s, dh = ih * s;
    dst = SkRect::MakeXYWH(x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
    if (fit == "cover") {
      // Recorta el exceso del box — paridad CONTENT_FIT_COVER.
      c.save();
      c.clipRect(SkRect::MakeXYWH(x, y, w, h), true);
      c.drawImageRect(n.image.get(), src, dst, SkSamplingOptions(), nullptr,
                      SkCanvas::kFast_SrcRectConstraint);
      c.restore();
      return;
    }
  }
  SkPaint p;
  p.setAlphaf((float)alpha);
  c.drawImageRect(n.image.get(), src, dst, SkSamplingOptions(), &p,
                  SkCanvas::kFast_SrcRectConstraint);
}

// ── Hit-test ─────────────────────────────────────────────────────

// El walk compartido: devuelve la cadena raíz→hoja invertida (path
// [hoja…raíz]) del punto, igual que hitTest pero sin filtro de evento.
static bool walkHit(std::unordered_map<int, SkiaNode> &nodes,
                    const std::vector<int> &roots, float x, float y,
                    std::vector<int> &path) {
  std::function<bool(int, float, float)> walk = [&](int id, float ox,
                                                    float oy) {
    auto it = nodes.find(id);
    if (it == nodes.end())
      return false;
    SkiaNode &n = it->second;
    if (n.displayNone || !n.hasRect || n.absorbedBy)
      return false;
    float ax = ox + n.rx, ay = oy + n.ry;
    bool inside = x >= ax && y >= ay && x < ax + n.rw && y < ay + n.rh;
    if (n.overflowClip && !inside)
      return false;
    if (inside) {
      for (auto ri = n.children.rbegin(); ri != n.children.rend(); ++ri)
        if (walk(*ri, ax - n.scrollX, ay - n.scrollY)) {
          path.push_back(id);
          return true;
        }
      path.push_back(id);
      return true;
    }
    for (auto ri = n.children.rbegin(); ri != n.children.rend(); ++ri)
      if (walk(*ri, ax - n.scrollX, ay - n.scrollY)) {
        path.push_back(id);
        return true;
      }
    return false;
  };
  for (auto ri = roots.rbegin(); ri != roots.rend(); ++ri)
    if (walk(*ri, 0, 0))
      return true;
  return false;
}

int SkiaTree::hitTest(float x, float y, const std::string &event) {
  // DFS top-down (hijos en z inverso) vía walkHit; `path` = cadena
  // [hoja…raíz]. El bind lo busca la burbuja desde lo más profundo —
  // paridad con la propagación BUBBLE de GtkGesture (la gesture del
  // ancestro captura solo si el hijo no tiene handler).
  std::vector<int> path;
  if (!walkHit(nodes, roots, x, y, path))
    return 0;
  for (int pi : path) {
    auto it = nodes.find(pi);
    if (it != nodes.end() && it->second.events.count(event))
      return pi;
  }
  return 0;
}

int SkiaTree::nodeAt(float x, float y) {
  std::vector<int> path;
  if (!walkHit(nodes, roots, x, y, path))
    return 0;
  return path.front(); // [hoja…raíz]
}

bool SkiaTree::pointInNode(int id, float x, float y, float &lx,
                           float &ly) const {
  // Posición absoluta del nodo = suma de rects de su cadena menos el
  // scroll de cada ancestro scrollable.
  float ax = 0, ay = 0;
  if (!absPos(id, ax, ay))
    return false;
  lx = x - ax;
  ly = y - ay;
  return true;
}

int SkiaTree::scrollableAt(float x, float y) {
  std::vector<int> path;
  if (!walkHit(nodes, roots, x, y, path))
    return 0;
  for (int id : path) {
    auto it = nodes.find(id);
    if (it != nodes.end() &&
        (it->second.type == "scroll" || it->second.type == "scroll-view"))
      return id;
  }
  return 0;
}

bool SkiaTree::absPos(int id, float &ax, float &ay) const {
  // Cadena raíz→id por parent — rects padre-relativos + scroll de cada
  // ancestro (el scroll propio NO mueve la caja del nodo, sí a hijos).
  ax = ay = 0;
  std::vector<int> chain;
  int cur = id;
  while (cur) {
    auto it = nodes.find(cur);
    if (it == nodes.end())
      return false;
    chain.push_back(cur);
    cur = it->second.parent;
  }
  for (auto ri = chain.rbegin(); ri != chain.rend(); ++ri) {
    const SkiaNode &n = nodes.at(*ri);
    ax += n.rx;
    ay += n.ry;
    if (n.parent) {
      auto p = nodes.find(n.parent);
      if (p != nodes.end() &&
          (p->second.type == "scroll" || p->second.type == "scroll-view")) {
        ax -= p->second.scrollX;
        ay -= p->second.scrollY;
      }
    }
  }
  return nodes.at(id).hasRect;
}

void SkiaTree::extentWalk(const SkiaNode &n, float ox, float oy, bool vertical,
                          float &ext) const {
  for (int cid : n.children) {
    auto ci = nodes.find(cid);
    if (ci == nodes.end() || ci->second.displayNone || ci->second.absorbedBy)
      continue;
    const SkiaNode &c = ci->second;
    float ax = ox + c.rx, ay = oy + c.ry;
    ext = std::max(ext, vertical ? ay + c.rh : ax + c.rw);
    // Scroll anidado aporta su caja, no su contenido (scrollea dentro).
    if (c.type != "scroll" && c.type != "scroll-view")
      extentWalk(c, ax, ay, vertical, ext);
  }
}

float SkiaTree::contentExtent(int id, bool vertical) const {
  // Mayor borde de descendientes en el espacio del nodo (offsets
  // padre-relativos acumulados).
  auto it = nodes.find(id);
  if (it == nodes.end())
    return 0;
  float ext = 0;
  extentWalk(it->second, 0, 0, vertical, ext);
  return ext;
}

float SkiaTree::maxScrollY(int id) const {
  auto it = nodes.find(id);
  if (it == nodes.end())
    return 0;
  return std::max(0.f, contentExtent(id, true) - it->second.rh);
}

float SkiaTree::maxScrollX(int id) const {
  auto it = nodes.find(id);
  if (it == nodes.end())
    return 0;
  return std::max(0.f, contentExtent(id, false) - it->second.rw);
}

void SkiaTree::setScroll(int id, float x, float y) {
  auto it = nodes.find(id);
  if (it == nodes.end())
    return;
  SkiaNode &n = it->second;
  n.scrollX = std::clamp(x, 0.f, maxScrollX(id));
  n.scrollY = std::clamp(y, 0.f, maxScrollY(id));
}

bool SkiaTree::scrollBy(int id, float dx, float dy) {
  auto it = nodes.find(id);
  if (it == nodes.end())
    return false;
  SkiaNode &n = it->second;
  float nx = std::clamp(n.scrollX + dx, 0.f, maxScrollX(id));
  float ny = std::clamp(n.scrollY + dy, 0.f, maxScrollY(id));
  bool moved = nx != n.scrollX || ny != n.scrollY;
  n.scrollX = nx;
  n.scrollY = ny;
  return moved;
}

void SkiaTree::setImage(int id, sk_sp<SkImage> img) {
  auto it = nodes.find(id);
  if (it != nodes.end())
    it->second.image = std::move(img);
}

bool SkiaTree::switchToggle(int id) {
  auto it = nodes.find(id);
  if (it == nodes.end() || it->second.type != "switch")
    return false;
  bool on = it->second.props["checked"] == "true";
  it->second.props["checked"] = on ? "false" : "true";
  return !on;
}

float SkiaTree::sliderSetAt(int id, float localX) {
  auto it = nodes.find(id);
  if (it == nodes.end() || it->second.type != "slider")
    return 0;
  SkiaNode &n = it->second;
  float lo = 0, hi = 100;
  if (auto p = n.props.find("min"); p != n.props.end())
    lo = strtof(p->second.c_str(), nullptr);
  if (auto p = n.props.find("max"); p != n.props.end())
    hi = strtof(p->second.c_str(), nullptr);
  if (hi <= lo)
    hi = lo + 1;
  float t = n.rw > 0 ? std::clamp(localX / n.rw, 0.f, 1.f) : 0.f;
  float v = lo + t * (hi - lo);
  char b[40];
  snprintf(b, sizeof(b), "%.10g", (double)v);
  n.props["progress"] = b;
  return v;
}

} // namespace elur::skia
