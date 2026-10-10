// dlEncoder.h — writer del Display List binario (ABI v2, ADR-0015)
// Núcleo compartido por los dos engines: cada bridge implementa el walker
// (jsi en elurBridgeHermes, quickjs en elurBridge) y este buffer emite los
// mismos bytes que encodeDisplayList() de src/transport/format.ts.
// La paridad byte-exacta se verifica on-device via ElurBridge.encodeOps.

#pragma once

#include <cstdint>
#include <cstring>
#include <stdexcept>
#include <string>
#include <vector>

namespace elur {

enum class DLOp : uint8_t {
  CreateNode = 1,
  UpdateText = 2,
  UpdateStyle = 3,
  UpdateProps = 4,
  InsertChild = 5,
  RemoveChild = 6,
  MoveChild = 7,
  DeleteNode = 8,
  AttachEvent = 9,
  DetachEvent = 10,
  NavPush = 11,
  NavPop = 12,
  NavReplace = 13,
  CreatePlatformView = 14,
  UpdatePlatformViewProps = 15,
  SetPlatformViewVisible = 16,
  Layout = 17,
  // ADR-0054 — lista nativa (nivel item): plantilla + datos + mutaciones.
  SetListTemplate = 18,
  SetListItems = 19,
  ListSplice = 20,
  ListUpdate = 21,
  ListMove = 22,
  // ADR-0057 — reset de estado efímero al rebind del pool estructural.
  ResetNode = 23,
  // ADR-0108 — a11y como op dedicada: str16 key · u8 tag · payload
  // (tags: 0=f64, 1=str16, 2=null, 3=u8 bool).
  UpdateSemantics = 24,
};

constexpr uint8_t DL_ABI_VERSION = 11; // ADR-0165: transition lleva str32 JSON en custom
constexpr uint8_t DL_MAGIC_HI = 0x45;  // 'E'
constexpr uint8_t DL_MAGIC_LO = 0x4c;  // 'L'

class DLBuf {
public:
  std::vector<uint8_t> bytes;

  void u8(uint32_t v) { bytes.push_back(static_cast<uint8_t>(v & 0xff)); }
  void u16(uint32_t v) {
    bytes.push_back(static_cast<uint8_t>((v >> 8) & 0xff));
    bytes.push_back(static_cast<uint8_t>(v & 0xff));
  }
  void i32(int32_t v) {
    uint32_t u = static_cast<uint32_t>(v);
    bytes.push_back(static_cast<uint8_t>((u >> 24) & 0xff));
    bytes.push_back(static_cast<uint8_t>((u >> 16) & 0xff));
    bytes.push_back(static_cast<uint8_t>((u >> 8) & 0xff));
    bytes.push_back(static_cast<uint8_t>(u & 0xff));
  }
  void f32(float v) {
    uint32_t u;
    std::memcpy(&u, &v, 4);
    i32(static_cast<int32_t>(u));
  }
  // f64 big-endian (ABI v5 — payload numérico de update-style).
  void f64(double v) {
    uint64_t u;
    std::memcpy(&u, &v, 8);
    for (int i = 7; i >= 0; i--) {
      bytes.push_back(static_cast<uint8_t>((u >> (i * 8)) & 0xff));
    }
  }
  // >0xffff no cabe en el prefijo u16: fail-fast (truncar
  // desincronizaría el frame) — espejo del guard de format.ts.
  void str16(const std::string &s) {
    if (s.size() > 0xffff) {
      throw std::overflow_error("str16 overflow");
    }
    u16(static_cast<uint32_t>(s.size()));
    bytes.insert(bytes.end(), s.begin(), s.end());
  }
  void str32(const std::string &s) {
    i32(static_cast<int32_t>(s.size()));
    bytes.insert(bytes.end(), s.begin(), s.end());
  }
  void header(int32_t frame, int32_t opCount) {
    u8(DL_MAGIC_HI);
    u8(DL_MAGIC_LO);
    u8(DL_ABI_VERSION);
    u8(0);
    i32(frame);
    i32(opCount);
  }
  // opCount ocupa bytes 8..11 — el encoder lo escribe antes de que el
  // árbol Yoga emita sus ops `layout`; los que llegan después se suman.
  void addOpCount(int32_t extra) {
    uint32_t cur = (static_cast<uint32_t>(bytes[8]) << 24) |
                   (static_cast<uint32_t>(bytes[9]) << 16) |
                   (static_cast<uint32_t>(bytes[10]) << 8) |
                   static_cast<uint32_t>(bytes[11]);
    cur += static_cast<uint32_t>(extra);
    bytes[8] = static_cast<uint8_t>((cur >> 24) & 0xff);
    bytes[9] = static_cast<uint8_t>((cur >> 16) & 0xff);
    bytes[10] = static_cast<uint8_t>((cur >> 8) & 0xff);
    bytes[11] = static_cast<uint8_t>(cur & 0xff);
  }
};

} // namespace elur
