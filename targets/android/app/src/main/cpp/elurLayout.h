// elurYoga.h — árbol Yoga único en C++ (P1-TREE, ADR-0018)
// Fuente de verdad del layout: YGNodeRef por id, mantenido por los bridges
// observando el stream de ops en flushOps. calculateLayout corre en el
// hilo JS (fuera del UI thread); los resultados se emiten como ops
// `layout` (ABI 17) que Kotlin aplica — y el path Skia consumirá nativo.
// Engine-agnostic: solo JNI + Yoga C API.

#pragma once

#include "dlEncoder.h"
#include <jni.h>
#include <string>

namespace elur {

// Inicializa el módulo (llamado una vez por init del bridge).
void yogaInit(JavaVM *jvm, jobject renderer);

// Libera todo el árbol y el renderer (reset entre inits).
void yogaReset();

// Mirror de ops del Display List sobre el árbol.
void yogaCreateNode(int id, const std::string &type);
void yogaInsertChild(int parentId, int childId, int index);
void yogaRemoveChild(int parentId, int childId);
void yogaMoveChild(int parentId, int childId, int index);
void yogaDeleteNode(int id);
// Re-medida post-apply (Kotlin → nativeMarkLeavesDirty): el contenido
// de update-text/update-props aterriza en la View DESPUÉS del layout
// del batch — sin este segundo dirty la hoja conserva la medida vacía
// (h≈0) cacheada para siempre. No-op en nodos sin measureFunc.
void yogaMarkLeafDirty(int id);
// style entry: value es num en unidades LÓGICAS si isNum (ADR-0120 —
// sin ×density), o string a resolver. Los ops `layout` emitidos llevan
// coordenadas lógicas: applyLayout convierte a px en Kotlin.
void yogaSetStyle(int id, const std::string &key, double num,
                  const std::string &str, bool isNum);

// Viewport reportado por Kotlin (px reales) + dirección ambiente
// (layoutDirection RTL — force_rtl, locale árabe/hebreo). Marca dirty
// y, si hay cambios pendientes, calcula y emite layout ops directo.
void yogaSetViewport(float w, float h, float density, bool rtl);

// Si el árbol está dirty y hay viewport: calculateLayout y append de
// ops `layout` al buffer. Devuelve cuántos ops emitió.
int yogaLayoutIfDirty(DLBuf &out);

// ADR-0121: árboles Yoga de fila para ElurListView — la plantilla se
// registra al inflar el holder y sus hojas miden la View reciclada real
// vía ElurRowYoga.measureRowNode. Estilos en unidades lógicas; rects
// devueltos en px (la conversión vive en C++).
int yogaRowTreeCreate(JNIEnv *env, jobject rowYoga);
void yogaRowNode(int treeId, int key, int parentKey, const std::string &type);
void yogaRowStyle(int treeId, int key, const std::string &name, bool isNum,
                  double num, const std::string &str);
void yogaRowStyleReset(int treeId, int key, const std::string &name);
jintArray yogaRowLayout(JNIEnv *env, int treeId, float wPx, bool forceWidth);
void yogaRowFree(int treeId);

// ADR-0122: delegado de layout por subárbol. `layout` prop marca el
// nodo (los hijos siguen adjuntos — Yoga 3.2.1 prohíbe measure func en
// nodos con hijos): post-pasada, ElurRenderer.customMeasure fija las
// dims auto (SetWidth/Height + recálculo) y customLayout aporta los
// rects de hijos → g_customRects. yogaMeasureChild corre
// CalculateLayout del subárbol de un hijo al ancho que el delegado da.
void yogaSetCustomLayout(int id, bool on);
bool yogaMeasureChild(int id, float wPx, float hPx, float out[2]);

// Nodos vivos del árbol (g_nodes.size()) — métrica de registro real.
// SOLO llamarlo en el JsThread: g_nodes no tiene sincronización, una
// lectura concurrente desde main es data race (V13/ADR-0111).
int yogaNodeCount();

// Emite los layout ops calculados como un frame propio al renderer.
// R4.4/ADR-0085: reqSeq > 0 liga la respuesta al requestLeafRemeasure
// #reqSeq del renderer (id de frame = -reqSeq — respuestas con seq
// superado por un request más nuevo se descartan como stale).
// reqSeq <= 0: frame host-initiated sin request (resize de viewport) —
// toma un id del contador interno (base 1e6, nunca colisiona).
void yogaFlushLayoutFrame(int reqSeq);

} // namespace elur
