// elur_layout_style.h — tabla normativa clave de estilo → setter de
// Yoga, compartida por todos los hosts nativos (ADR-0174). Una sola
// copia: Android (elurYoga.cpp), Linux (elur_yoga.cpp) y el oráculo
// (native/layout-oracle) incluyen este header — el oráculo valida la
// misma tabla que shipean los hosts, no una paralela.
//
// CONTRATO del wire: la op de estilo llega como (key, num, str, isNum)
// — isNum=true cuando el JS emitió un número (válido para toda clave
// numérica); isNum=false pone el literal en str ("50%", "auto",
// "row"…). Un valor ausente (str vacío, isNum=false) NO equivale a 0:
// la prop no se toca. El padding de una hoja con measureFunc NO pasa
// por aquí — el caller lo desvía al host (la medida ya lo incluye; ver
// nodeSetStyle/yogaSetStyle de cada target).
#pragma once

#include <string>
#include <yoga/Yoga.h>

namespace elur::layout {

// Sufijo de edge (de paddingX, marginX, borderXWidth o posición
// lógica/física) → YGEdge. Sinónimos: ""/All/all→All; Block* resuelve a
// ejes físicos (Yoga no tiene writing-mode — horizontal-tb fijo, §5.4).
// Default Left para sufijos desconocidos.
YGEdge edgeOf(const std::string &suffix);

// "N%" → N en out. Rechaza "" y "%".
bool pctOf(const std::string &s, float &out);

// Aplica una prop de estilo al nodo. Devuelve true si la clave afecta
// al layout (el caller marca dirty); false si es visual (color,
// fontSize…), desconocida o de valor inaplicable.
bool applyStyleProp(YGNodeRef n, const std::string &key, double num,
                    const std::string &str, bool isNum);

} // namespace elur::layout
