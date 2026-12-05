// elur_yoga.h — árbol Yoga único del host Linux (P1-TREE, port de
// targets/android elurYoga.cpp sin JNI ni árboles de fila).
//
// Un YGNodeRef por id del Display List; las ops create/insert/remove/
// move/delete/update-style actualizan el árbol espejo y
// yogaLayoutIfDirty() recalcula una vez por frame y emite rects por
// DFS al aplicador (delta-cache como Android: solo ids con rect
// cambiado).
//
// Medida de hojas: hook síncrono al aplicador — mismo hilo GTK/JS
// (modelo single-thread del host, ADR-0158); no hace falta el
// dispatch-a-main + drain de Android porque la medida no cruza hilos.
//
// Unidades lógicas end-to-end (ADR-0120): sin density aquí — la
// conversión a px físicos es responsabilidad del llamador (dpi_scale
// llega por yogaSetViewport si hiciera falta; GTK ya trabaja en px
// lógicos del monitor, scale factor lo aplica internamente).
#pragma once

#include <cstdint>
#include <functional>
#include <layout/elur_layout.h>
#include <string>

namespace elur::yoga {

// hook(id, w, wMode, h, hMode) → tamaño deseado de la hoja.
// baseline(id, w, h) → offset del baseline desde el top; default h.
using BaselineHook = std::function<float(int id, float w, float h)>;
using MeasureHook = std::function<void(int id, float w, int wMode, float h,
                                       int hMode, float &outW, float &outH)>;

// cb(id, relX, relY, w, h) — relX/relY respecto al padre del árbol
// (coordenadas de Yoga, lo que GtkFixed espera al anidar).
using RectSink =
    std::function<void(int id, float x, float y, float w, float h)>;

void init();
void shutdown();

// Viewport en unidades lógicas — un resize llama a esto y dirtya.
void setViewport(float w, float h, bool rtl);

// Espejo de ops del Display List.
void nodeCreate(int id, const std::string &type);
void nodeDelete(int id);
void nodeInsert(int parentId, int childId, int index);
void nodeRemove(int parentId, int childId);
void nodeMove(int parentId, int childId, int index);
// update-style: isNum decide el carril f64/str del wire tipado
// (ADR-0050). null llega como str vacío → retirada de clave.
void nodeSetStyle(int id, const std::string &key, bool isNum, double num,
                  const std::string &str);
// Texto de hoja (update-text) — marca dirty para re-medida.
void nodeSetText(int id);
// Prop `dir` — dirección de layout del subárbol (paridad
// gtk_widget_set_direction: hereda por descendencia Yoga).
void nodeSetDir(int id, bool rtl);

// Hijos text absorbidos por un button (label): su update-text redirige
// el dirty al button — el hijo queda fuera del árbol visual.
void absorbIntoButton(int textId, int buttonId);

// Dirty explícito desde fuera (p.ej. props que afectan medida).
void markDirty();

/** Re-mide todas las hojas (measureFunc) — cambio de fontScale. */
void markAllLeavesDirty();
bool hasViewport();

// Recalcula si dirty y emite rects a sink (solo deltas). Devuelve
// cuántos rects se emitieron.
int layoutIfDirty(const RectSink &sink);

// Dump completo del árbol tras la última pasada — formato [rect] de
// ElurTrace (Android) para el harness de paridad geométrica.
void dumpRects(FILE *out);

// Rect de un nodo tras el último layout (para superficies internas,
// p.ej. contenido de scroll).
// Padding host-side de hojas (Yoga lo salta en nodos con measureFunc).
void padOf(int id, float &l, float &t, float &r, float &b);
bool rectOf(int id, float &x, float &y, float &w, float &h);

// Margin numérico (points) resuelto en un edge físico (ELUR_EDGE_*); 0 si pct/auto.
float nodeStyleMargin(int id, uint8_t edge);

// La hoja con measure func necesita saber su widget — el hook recibe id.
void setMeasureHook(MeasureHook hook);
void setBaselineHook(BaselineHook hook);

// Tipo de un nodo (para isLeafType / absorb en el aplicador).
std::string nodeType(int id);

} // namespace elur::yoga
