// native/layout-oracle/oracle_core.cpp — núcleo reentrante y engine-agnostic
// de yoga_oracle (ADR-0107 / ADR-0231). Compila sin cambios a ejecutable CLI,
// librería compartida `libelur_oracle` y módulo WASM/WASI `yoga_oracle.wasm`.

#include "elur_oracle.h"

#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <layout/elur_layout_style.h>
#include <sstream>
#include <string>
#include <unordered_map>
#include <vector>
#include <yoga/Yoga.h>

namespace {

struct MeasureSpec {
  float w = 0, h = 0, lineH = 0;
  int maxLines = 0;
};

struct OracleSession {
  YGConfigRef cfg = nullptr;
  std::unordered_map<std::string, YGNodeRef> nodes;
  std::vector<std::string> order;
  std::unordered_map<YGNodeRef, MeasureSpec> measures;

  OracleSession() {
    cfg = YGConfigNew();
    YGConfigSetPointScaleFactor(cfg, 0.f);
    YGConfigSetErrata(cfg, YGErrataNone);
  }

  ~OracleSession() {
    for (auto &kv : nodes) {
      YGNodeFree(kv.second);
    }
    if (cfg)
      YGConfigFree(cfg);
  }
};

static YGSize measureCb(YGNodeConstRef n, float w, YGMeasureMode wm, float h,
                        YGMeasureMode hm) {
  auto *session = static_cast<OracleSession *>(YGNodeGetContext(n));
  MeasureSpec m{};
  if (session) {
    auto it = session->measures.find(const_cast<YGNodeRef>(n));
    if (it != session->measures.end())
      m = it->second;
  }
  float outW = m.w;
  if (wm == YGMeasureModeExactly)
    outW = w;
  else if (wm == YGMeasureModeAtMost && w < outW)
    outW = w;
  float lines = 1.f;
  if (m.lineH > 0.f && outW < m.w - 0.5f && outW > 0.f)
    lines = std::ceil(m.w / outW);
  if (m.maxLines > 0 && lines > (float)m.maxLines)
    lines = (float)m.maxLines;
  float outH = m.lineH > 0.f ? m.lineH * lines : m.h;
  if (hm == YGMeasureModeExactly)
    outH = h;
  else if (hm == YGMeasureModeAtMost && h < outH)
    outH = h;
  return {outW, outH};
}

static void applyProp(YGNodeRef n, const std::string &kv) {
  auto eq = kv.find('=');
  if (eq == std::string::npos)
    return;
  std::string k = kv.substr(0, eq), v = kv.substr(eq + 1);
  char *end = nullptr;
  float num = std::strtof(v.c_str(), &end);
  bool isNum = !v.empty() && end == v.c_str() + v.size();
  elur::layout::applyStyleProp(n, k, num, v, isNum);
}

static std::string evalProgram(const std::string &program) {
  OracleSession session;
  std::string result;
  std::istringstream in(program);
  std::string line;
  char rowBuf[512];

  while (std::getline(in, line)) {
    if (!line.empty() && line.back() == '\r')
      line.pop_back();
    std::istringstream ss(line);
    std::string cmd;
    ss >> cmd;
    if (cmd == "node") {
      std::string id, parent, props;
      ss >> id >> parent;
      std::getline(ss, props);
      YGNodeRef n = YGNodeNewWithConfig(session.cfg);
      YGNodeSetContext(n, &session);
      std::istringstream ps(props);
      std::string kv;
      while (std::getline(ps, kv, ',')) {
        auto s = kv.find_first_not_of(" \t");
        if (s == std::string::npos)
          continue;
        std::string p = kv.substr(s);
        if (p.rfind("measure=", 0) == 0) {
          MeasureSpec ms;
          std::sscanf(p.c_str() + 8, "%fx%fx%fx%d", &ms.w, &ms.h, &ms.lineH,
                      &ms.maxLines);
          session.measures[n] = ms;
          YGNodeSetMeasureFunc(n, measureCb);
          continue;
        }
        applyProp(n, p);
      }
      session.nodes[id] = n;
      session.order.push_back(id);
      if (parent != "-") {
        auto it = session.nodes.find(parent);
        if (it != session.nodes.end())
          YGNodeInsertChild(it->second, n, YGNodeGetChildCount(it->second));
      }
    } else if (cmd == "layout") {
      std::string root;
      float w = 0, h = 0;
      ss >> root >> w >> h;
      auto it = session.nodes.find(root);
      if (it != session.nodes.end()) {
        YGNodeCalculateLayout(it->second, w, h, YGDirectionLTR);
        for (const auto &id : session.order) {
          auto nit = session.nodes.find(id);
          if (nit == session.nodes.end())
            continue;
          int nWritten = std::snprintf(
              rowBuf, sizeof(rowBuf), "%s %.2f %.2f %.2f %.2f\n", id.c_str(),
              (double)YGNodeLayoutGetLeft(nit->second),
              (double)YGNodeLayoutGetTop(nit->second),
              (double)YGNodeLayoutGetWidth(nit->second),
              (double)YGNodeLayoutGetHeight(nit->second));
          if (nWritten > 0)
            result.append(rowBuf, (size_t)nWritten);
        }
      }
    }
  }
  return result;
}

} // namespace

extern "C" {

ELUR_ORACLE_EXPORT int32_t elur_oracle_eval(const char *input,
                                            int32_t input_len,
                                            char *out,
                                            int32_t out_cap) {
  if (!input || input_len < 0)
    return -1;
  std::string program(input, (size_t)input_len);
  std::string res = evalProgram(program);
  int32_t needed = (int32_t)res.size();
  if (!out || out_cap < needed)
    return -needed;
  if (needed > 0)
    std::memcpy(out, res.data(), (size_t)needed);
  return needed;
}

ELUR_ORACLE_EXPORT void *elur_oracle_alloc(int32_t size) {
  if (size <= 0)
    return nullptr;
  return std::malloc((size_t)size);
}

ELUR_ORACLE_EXPORT void elur_oracle_free(void *ptr) { std::free(ptr); }

ELUR_ORACLE_EXPORT int32_t elur_oracle_abi_version(void) { return 1; }

} // extern "C"
