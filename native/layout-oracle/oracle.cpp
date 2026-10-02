// Oráculo de layout (ADR-0107): corre el Yoga vendored del target
// Android FUERA del device — mismo código C++, compilado host-side.
// Formato stdin (una línea por instrucción):
//   node <id> <parentId|-> <k=v>[,<k=v>…]      # k=v usa la notación del
//                                            #    vocabulario de estilos
//   layout <rootId> <w> <h>                   # calcula y vuelca rects
// Salida: una línea "id x y w h" por nodo, en orden de aparición.
// El CLI (cli/layout-oracle.mjs) compara contra los rects esperados del
// corpus (derivados del browser — §4.1 perfil L1).
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <sstream>
#include <string>
#include <unordered_map>
#include <vector>
#include <yoga/Yoga.h>

static YGConfigRef g_cfg;
static std::unordered_map<std::string, YGNodeRef> g_nodes;
static std::vector<std::string> g_order;

static YGEdge edgeOf(const std::string &k) {
  if (k == "Top" || k == "BlockStart")
    return YGEdgeTop;
  if (k == "Bottom" || k == "BlockEnd")
    return YGEdgeBottom;
  if (k == "Left")
    return YGEdgeLeft;
  if (k == "Right")
    return YGEdgeRight;
  if (k == "Start" || k == "InlineStart")
    return YGEdgeStart;
  if (k == "End" || k == "InlineEnd")
    return YGEdgeEnd;
  if (k == "Horizontal" || k == "Inline")
    return YGEdgeHorizontal;
  if (k == "Vertical" || k == "Block")
    return YGEdgeVertical;
  return YGEdgeAll;
}

static void applyProp(YGNodeRef n, const std::string &kv) {
  auto eq = kv.find('=');
  if (eq == std::string::npos)
    return;
  std::string k = kv.substr(0, eq), v = kv.substr(eq + 1);
  bool pct = !v.empty() && v.back() == '%';
  float num = std::atof(v.c_str());
  if (k == "flexDirection")
    YGNodeStyleSetFlexDirection(n, v == "row" ? YGFlexDirectionRow
                                              : YGFlexDirectionColumn);
  else if (k == "justifyContent")
    YGNodeStyleSetJustifyContent(n, v == "center"     ? YGJustifyCenter
                                    : v == "flex-end" ? YGJustifyFlexEnd
                                    : v == "space-between"
                                        ? YGJustifySpaceBetween
                                    : v == "space-around" ? YGJustifySpaceAround
                                    : v == "space-evenly" ? YGJustifySpaceEvenly
                                                          : YGJustifyFlexStart);
  else if (k == "alignItems")
    YGNodeStyleSetAlignItems(n, v == "center"       ? YGAlignCenter
                                : v == "flex-start" ? YGAlignFlexStart
                                : v == "flex-end"   ? YGAlignFlexEnd
                                : v == "baseline"   ? YGAlignBaseline
                                                    : YGAlignStretch);
  else if (k == "alignSelf")
    YGNodeStyleSetAlignSelf(n, v == "center"       ? YGAlignCenter
                               : v == "flex-start" ? YGAlignFlexStart
                               : v == "flex-end"   ? YGAlignFlexEnd
                               : v == "baseline"   ? YGAlignBaseline
                               : YGAlignStretch == YGAlignStretch
                                   ? YGAlignAuto
                                   : YGAlignAuto);
  else if (k == "alignContent")
    YGNodeStyleSetAlignContent(n, v == "center"          ? YGAlignCenter
                                  : v == "flex-end"      ? YGAlignFlexEnd
                                  : v == "space-between" ? YGAlignSpaceBetween
                                                         : YGAlignStretch);
  else if (k == "flexWrap")
    YGNodeStyleSetFlexWrap(n, v == "wrap" ? YGWrapWrap : YGWrapNoWrap);
  else if (k == "flex")
    YGNodeStyleSetFlex(n, num);
  else if (k == "flexGrow")
    YGNodeStyleSetFlexGrow(n, num);
  else if (k == "flexShrink")
    YGNodeStyleSetFlexShrink(n, num);
  else if (k == "flexBasis")
    pct ? YGNodeStyleSetFlexBasisPercent(n, num)
        : YGNodeStyleSetFlexBasis(n, num);
  else if (k == "width" || k == "height") {
    // Yoga 2.0.1 vendored: API por eje (Width/Height), no por dimensión.
    bool w = k == "width";
    if (v == "auto") {
      if (w)
        YGNodeStyleSetWidthAuto(n);
      else
        YGNodeStyleSetHeightAuto(n);
    } else if (pct) {
      if (w)
        YGNodeStyleSetWidthPercent(n, num);
      else
        YGNodeStyleSetHeightPercent(n, num);
    } else {
      if (w)
        YGNodeStyleSetWidth(n, num);
      else
        YGNodeStyleSetHeight(n, num);
    }
  } else if (k == "minWidth" || k == "minHeight" || k == "maxWidth" ||
             k == "maxHeight") {
    bool w = k.back() == 'h';
    bool isMax = k.rfind("max", 0) == 0;
    if (isMax) {
      if (pct) {
        if (w)
          YGNodeStyleSetMaxWidthPercent(n, num);
        else
          YGNodeStyleSetMaxHeightPercent(n, num);
      } else {
        if (w)
          YGNodeStyleSetMaxWidth(n, num);
        else
          YGNodeStyleSetMaxHeight(n, num);
      }
    } else {
      if (pct) {
        if (w)
          YGNodeStyleSetMinWidthPercent(n, num);
        else
          YGNodeStyleSetMinHeightPercent(n, num);
      } else {
        if (w)
          YGNodeStyleSetMinWidth(n, num);
        else
          YGNodeStyleSetMinHeight(n, num);
      }
    }
  } else if (k == "gap")
    YGNodeStyleSetGap(n, YGGutterAll, num);
  else if (k == "rowGap")
    YGNodeStyleSetGap(n, YGGutterRow, num);
  else if (k == "columnGap")
    YGNodeStyleSetGap(n, YGGutterColumn, num);
  else if (k.rfind("padding", 0) == 0) {
    YGEdge e = edgeOf(k.substr(7));
    if (pct)
      YGNodeStyleSetPaddingPercent(n, e, num);
    else
      YGNodeStyleSetPadding(n, e, num);
  } else if (k.rfind("margin", 0) == 0) {
    YGEdge e = edgeOf(k.substr(6));
    if (v == "auto")
      YGNodeStyleSetMarginAuto(n, e);
    else if (pct)
      YGNodeStyleSetMarginPercent(n, e, num);
    else
      YGNodeStyleSetMargin(n, e, num);
  } else if (k == "aspectRatio")
    YGNodeStyleSetAspectRatio(n, num);
  else if (k == "boxSizing")
    YGNodeStyleSetBoxSizing(n, v == "content-box" ? YGBoxSizingContentBox
                                                  : YGBoxSizingBorderBox);
  else if (k == "direction")
    YGNodeStyleSetDirection(n, v == "rtl" ? YGDirectionRTL : YGDirectionLTR);
  else if (k == "display")
    YGNodeStyleSetDisplay(n, v == "none"       ? YGDisplayNone
                             : v == "contents" ? YGDisplayContents
                                               : YGDisplayFlex);
  else if (k.rfind("border", 0) == 0 && k.size() > 11 &&
           k.compare(k.size() - 5, 5, "Width") == 0) {
    std::string edge = k.substr(6, k.size() - 11);
    YGNodeStyleSetBorder(n, edgeOf(edge), num);
  } else if (k == "borderWidth")
    YGNodeStyleSetBorder(n, YGEdgeAll, num);
  else if (k == "position")
    YGNodeStyleSetPositionType(n, v == "absolute" ? YGPositionTypeAbsolute
                                  : v == "static" ? YGPositionTypeStatic
                                                  : YGPositionTypeRelative);
  else if (k.rfind("inset", 0) == 0 || k == "left" || k == "right" ||
           k == "top" || k == "bottom" || k == "start" || k == "end") {
    // left/right/top/bottom/start/end + insetInlineStart/…/BlockStart/…
    std::string ek = k;
    if (k.rfind("inset", 0) == 0 && k.size() > 5)
      ek = k.substr(5);
    YGEdge e = ek == "left"          ? YGEdgeLeft
               : ek == "right"       ? YGEdgeRight
               : ek == "top"         ? YGEdgeTop
               : ek == "bottom"      ? YGEdgeBottom
               : ek == "start"       ? YGEdgeStart
               : ek == "end"         ? YGEdgeEnd
               : ek == "InlineStart" ? YGEdgeStart
               : ek == "InlineEnd"   ? YGEdgeEnd
               : ek == "BlockStart"  ? YGEdgeTop
               : ek == "BlockEnd"    ? YGEdgeBottom
                                     : YGEdgeAll;
    if (pct)
      YGNodeStyleSetPositionPercent(n, e, num);
    else
      YGNodeStyleSetPosition(n, e, num);
  }
}

static void dump(YGNodeRef n) {
  for (auto &id : g_order) {
    auto it = g_nodes.find(id);
    if (it == g_nodes.end())
      continue;
    printf("%s %.2f %.2f %.2f %.2f\n", id.c_str(),
           (double)YGNodeLayoutGetLeft(it->second),
           (double)YGNodeLayoutGetTop(it->second),
           (double)YGNodeLayoutGetWidth(it->second),
           (double)YGNodeLayoutGetHeight(it->second));
  }
}

int main() {
  g_cfg = YGConfigNew();
  YGConfigSetPointScaleFactor(g_cfg, 0.f); // sin rounding a px — raw
  YGConfigSetErrata(g_cfg, YGErrataNone);  // explícita — mismo contrato
                                           // que el bridge (ADR-0110)
  char line[8192];
  while (std::fgets(line, sizeof(line), stdin)) {
    std::istringstream ss(line);
    std::string cmd;
    ss >> cmd;
    if (cmd == "node") {
      std::string id, parent, props;
      ss >> id >> parent;
      std::getline(ss, props);
      YGNodeRef n = YGNodeNewWithConfig(g_cfg);
      std::istringstream ps(props);
      std::string kv;
      while (std::getline(ps, kv, ',')) {
        auto s = kv.find_first_not_of(" \t");
        if (s != std::string::npos)
          applyProp(n, kv.substr(s));
      }
      g_nodes[id] = n;
      g_order.push_back(id);
      if (parent != "-") {
        auto it = g_nodes.find(parent);
        if (it != g_nodes.end())
          YGNodeInsertChild(it->second, n, YGNodeGetChildCount(it->second));
      }
    } else if (cmd == "layout") {
      std::string root;
      float w, h;
      ss >> root >> w >> h;
      auto it = g_nodes.find(root);
      if (it != g_nodes.end())
        YGNodeCalculateLayout(it->second, w, h, YGDirectionLTR);
      dump(it->second);
    }
  }
  return 0;
}
