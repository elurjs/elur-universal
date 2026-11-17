// elur_layout_style.cpp — ver header. La tabla es la semántica que
// servían las copias de Android/Linux (idénticas entre sí); el oráculo
// divergía en alignSelf/alignContent/flex y converge aquí (ADR-0174):
//   - `flex` numérico aplica (los hosts lo ignoraban → estilo visual).
//   - `flex` no numérico (none/auto) y gap con % quedan inaplicables —
//     Yoga no tiene gutter porcentual ni descomposición del shorthand.
//   - gap/flexGrow/flexShrink exigen isNum: un string aquí fijaba el
//     valor a 0 ("ausente, no 0").

#include "elur_layout_style.h"

#include <cstdlib>

namespace elur::layout {

YGEdge edgeOf(const std::string &suffix) {
  if (suffix.empty() || suffix == "All" || suffix == "all")
    return YGEdgeAll;
  if (suffix == "Top" || suffix == "top")
    return YGEdgeTop;
  if (suffix == "Right" || suffix == "right")
    return YGEdgeRight;
  if (suffix == "Bottom" || suffix == "bottom")
    return YGEdgeBottom;
  if (suffix == "Start" || suffix == "start" || suffix == "InlineStart" ||
      suffix == "inlineStart")
    return YGEdgeStart;
  if (suffix == "End" || suffix == "end" || suffix == "InlineEnd" ||
      suffix == "inlineEnd")
    return YGEdgeEnd;
  // Block edges: Yoga no tiene ejes de escritura — horizontal-tb fijo
  // (BlockStart→Top, BlockEnd→Bottom); writing-mode vertical es §5.4.
  if (suffix == "BlockStart" || suffix == "blockStart")
    return YGEdgeTop;
  if (suffix == "BlockEnd" || suffix == "blockEnd")
    return YGEdgeBottom;
  if (suffix == "Horizontal" || suffix == "horizontal" || suffix == "Inline" ||
      suffix == "inline")
    return YGEdgeHorizontal;
  if (suffix == "Vertical" || suffix == "vertical" || suffix == "Block" ||
      suffix == "block")
    return YGEdgeVertical;
  return YGEdgeLeft;
}

bool pctOf(const std::string &s, float &out) {
  if (s.size() < 2 || s.back() != '%')
    return false;
  out = strtof(s.c_str(), nullptr);
  return true;
}

bool applyStyleProp(YGNodeRef n, const std::string &key, double num,
                    const std::string &str, bool isNum) {
  // Unidades lógicas — sin ×density (la conversión vive en el borde de
  // medida/emisión de cada host, ADR-0120). Valor ausente (null → str
  // vacío): ausente, no "0" — sin este guard un {gap:null} apagaría el
  // gap en vez de conservarlo.
  if (!isNum && str.empty())
    return false;
  float v = static_cast<float>(num);
  float pct = 0.f;

  if (key == "flexDirection") {
    if (str == "column")
      YGNodeStyleSetFlexDirection(n, YGFlexDirectionColumn);
    else if (str == "row")
      YGNodeStyleSetFlexDirection(n, YGFlexDirectionRow);
    else if (str == "column-reverse")
      YGNodeStyleSetFlexDirection(n, YGFlexDirectionColumnReverse);
    else if (str == "row-reverse")
      YGNodeStyleSetFlexDirection(n, YGFlexDirectionRowReverse);
  } else if (key == "justifyContent") {
    if (str == "center")
      YGNodeStyleSetJustifyContent(n, YGJustifyCenter);
    else if (str == "flex-start")
      YGNodeStyleSetJustifyContent(n, YGJustifyFlexStart);
    else if (str == "flex-end")
      YGNodeStyleSetJustifyContent(n, YGJustifyFlexEnd);
    else if (str == "space-between")
      YGNodeStyleSetJustifyContent(n, YGJustifySpaceBetween);
    else if (str == "space-around")
      YGNodeStyleSetJustifyContent(n, YGJustifySpaceAround);
    else if (str == "space-evenly")
      YGNodeStyleSetJustifyContent(n, YGJustifySpaceEvenly);
  } else if (key == "alignItems") {
    if (str == "center")
      YGNodeStyleSetAlignItems(n, YGAlignCenter);
    else if (str == "flex-start")
      YGNodeStyleSetAlignItems(n, YGAlignFlexStart);
    else if (str == "flex-end")
      YGNodeStyleSetAlignItems(n, YGAlignFlexEnd);
    else if (str == "stretch")
      YGNodeStyleSetAlignItems(n, YGAlignStretch);
    else if (str == "baseline")
      YGNodeStyleSetAlignItems(n, YGAlignBaseline);
  } else if (key == "alignContent") {
    if (str == "center")
      YGNodeStyleSetAlignContent(n, YGAlignCenter);
    else if (str == "flex-start")
      YGNodeStyleSetAlignContent(n, YGAlignFlexStart);
    else if (str == "flex-end")
      YGNodeStyleSetAlignContent(n, YGAlignFlexEnd);
    else if (str == "stretch")
      YGNodeStyleSetAlignContent(n, YGAlignStretch);
    else if (str == "space-between")
      YGNodeStyleSetAlignContent(n, YGAlignSpaceBetween);
    else if (str == "space-around")
      YGNodeStyleSetAlignContent(n, YGAlignSpaceAround);
    else if (str == "space-evenly")
      YGNodeStyleSetAlignContent(n, YGAlignSpaceEvenly);
    else if (str == "baseline")
      YGNodeStyleSetAlignContent(n, YGAlignBaseline);
    else
      return false;
  } else if (key == "aspectRatio") {
    // Ratio w/h unitless — sin density (num crudo como flexGrow). Yoga
    // lo aplica cuando una dimensión queda indefinida; min/max ganan.
    if (!isNum)
      return false;
    YGNodeStyleSetAspectRatio(n, static_cast<float>(num));
  } else if (key == "gap") {
    if (!isNum)
      return false; // gutter porcentual no existe en Yoga
    YGNodeStyleSetGap(n, YGGutterAll, v);
  } else if (key == "rowGap") {
    if (!isNum)
      return false;
    YGNodeStyleSetGap(n, YGGutterRow, v);
  } else if (key == "columnGap") {
    if (!isNum)
      return false;
    YGNodeStyleSetGap(n, YGGutterColumn, v);
  } else if (key.rfind("padding", 0) == 0) {
    YGEdge e = edgeOf(key.substr(7));
    if (isNum)
      YGNodeStyleSetPadding(n, e, v);
    else if (pctOf(str, pct))
      YGNodeStyleSetPaddingPercent(n, e, pct);
    else
      return false;
  } else if (key.rfind("margin", 0) == 0) {
    YGEdge e = edgeOf(key.substr(6));
    if (isNum)
      YGNodeStyleSetMargin(n, e, v);
    else if (pctOf(str, pct))
      YGNodeStyleSetMarginPercent(n, e, pct);
    else if (str == "auto")
      YGNodeStyleSetMarginAuto(n, e);
    else
      return false;
  } else if (key == "width") {
    if (isNum)
      YGNodeStyleSetWidth(n, v);
    else if (pctOf(str, pct))
      YGNodeStyleSetWidthPercent(n, pct);
    else if (str == "auto")
      YGNodeStyleSetWidthAuto(n);
    else
      return false;
  } else if (key == "height") {
    if (isNum)
      YGNodeStyleSetHeight(n, v);
    else if (pctOf(str, pct))
      YGNodeStyleSetHeightPercent(n, pct);
    else if (str == "auto")
      YGNodeStyleSetHeightAuto(n);
    else
      return false;
  } else if (key == "flex") {
    // Shorthand numérico: Yoga lo expande a grow/shrink (basis auto).
    // `flex:none|auto` no es representable con este setter — inaplicable.
    if (!isNum)
      return false;
    YGNodeStyleSetFlex(n, v);
  } else if (key == "flexGrow") {
    if (!isNum)
      return false;
    YGNodeStyleSetFlexGrow(n, v);
  } else if (key == "flexShrink") {
    if (!isNum)
      return false;
    YGNodeStyleSetFlexShrink(n, v);
  } else if (key == "position") {
    // static: el nodo no participa de offsets (top/left no aplican),
    // a diferencia de relative que sí los desplaza.
    YGNodeStyleSetPositionType(n, str == "absolute" ? YGPositionTypeAbsolute
                                  : str == "static" ? YGPositionTypeStatic
                                                    : YGPositionTypeRelative);
  } else if (key == "top" || key == "bottom" || key == "left" ||
             key == "right" || key == "start" || key == "end" ||
             key == "insetInlineStart" || key == "insetInlineEnd" ||
             key == "insetBlockStart" || key == "insetBlockEnd" ||
             key == "inset") {
    // Edges físicos + lógicos. inset*= posición por borde lógico;
    // inset solo = todos los edges (CSS inset shorthand).
    std::string suffix = key;
    if (key == "insetInlineStart")
      suffix = "InlineStart";
    else if (key == "insetInlineEnd")
      suffix = "InlineEnd";
    else if (key == "insetBlockStart")
      suffix = "BlockStart";
    else if (key == "insetBlockEnd")
      suffix = "BlockEnd";
    else if (key == "inset")
      suffix = "";
    YGEdge e = edgeOf(suffix);
    if (isNum)
      YGNodeStyleSetPosition(n, e, v);
    else if (pctOf(str, pct))
      YGNodeStyleSetPositionPercent(n, e, pct);
    else
      return false;
  } else if (key == "flexWrap") {
    YGNodeStyleSetFlexWrap(n, str == "wrap" ? YGWrapWrap : YGWrapNoWrap);
  } else if (key == "alignSelf") {
    if (str == "center")
      YGNodeStyleSetAlignSelf(n, YGAlignCenter);
    else if (str == "flex-start")
      YGNodeStyleSetAlignSelf(n, YGAlignFlexStart);
    else if (str == "flex-end")
      YGNodeStyleSetAlignSelf(n, YGAlignFlexEnd);
    else if (str == "stretch")
      YGNodeStyleSetAlignSelf(n, YGAlignStretch);
    else if (str == "baseline")
      YGNodeStyleSetAlignSelf(n, YGAlignBaseline);
  } else if (key == "flexBasis") {
    if (isNum)
      YGNodeStyleSetFlexBasis(n, v);
    else if (pctOf(str, pct))
      YGNodeStyleSetFlexBasisPercent(n, pct);
    else if (str == "auto")
      YGNodeStyleSetFlexBasisAuto(n);
    else
      return false;
  } else if (key == "minWidth") {
    if (isNum)
      YGNodeStyleSetMinWidth(n, v);
    else if (pctOf(str, pct))
      YGNodeStyleSetMinWidthPercent(n, pct);
    else
      return false;
  } else if (key == "maxWidth") {
    if (isNum)
      YGNodeStyleSetMaxWidth(n, v);
    else if (pctOf(str, pct))
      YGNodeStyleSetMaxWidthPercent(n, pct);
    else
      return false;
  } else if (key == "minHeight") {
    if (isNum)
      YGNodeStyleSetMinHeight(n, v);
    else if (pctOf(str, pct))
      YGNodeStyleSetMinHeightPercent(n, pct);
    else
      return false;
  } else if (key == "maxHeight") {
    if (isNum)
      YGNodeStyleSetMaxHeight(n, v);
    else if (pctOf(str, pct))
      YGNodeStyleSetMaxHeightPercent(n, pct);
    else
      return false;
  } else if (key == "display") {
    // "none" colapsa el nodo del layout (el apagado visual es del host).
    // "contents": el nodo no genera caja; sus hijos se elevan al flex
    // del abuelo — el host mantiene la vista VISIBLE y sin clip.
    YGNodeStyleSetDisplay(n, str == "none"       ? YGDisplayNone
                             : str == "contents" ? YGDisplayContents
                                                 : YGDisplayFlex);
  } else if (key == "boxSizing") {
    // content-box: width/height excluyen padding+border.
    YGNodeStyleSetBoxSizing(n, str == "content-box" ? YGBoxSizingContentBox
                                                    : YGBoxSizingBorderBox);
  } else if (key == "direction") {
    // direction por nodo (estilo) — resuelve Start/End y el orden del
    // flex. El prop `dir` sigue para el lado visual del texto.
    YGNodeStyleSetDirection(n, str == "rtl" ? YGDirectionRTL : YGDirectionLTR);
  } else if (key == "borderWidth" ||
             (key.rfind("border", 0) == 0 && key.size() > 11 &&
              key.compare(key.size() - 5, 5, "Width") == 0)) {
    // Bordes en el árbol — borderWidth/Edges ocupan espacio de layout
    // (border-box los incluye). La parte visual (stroke) es del host.
    std::string edge = key.substr(6);
    edge = edge.substr(0, edge.size() - 5); // quita "Width"
    if (isNum)
      YGNodeStyleSetBorder(n, edgeOf(edge), v);
    else
      return false;
  } else {
    return false; // estilo visual (color, fontSize…) — no afecta layout
  }
  return true;
}

} // namespace elur::layout
