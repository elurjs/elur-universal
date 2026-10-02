// CONTRATO CESM (ADR-0113) — proyección de bytes crudos sobre regiones
// plain: escritura/lectura de rangos arbitrarios, strings con prefijo
// u32 LE y structs empacados por layout declarativo. Todo va bajo el
// mismo seqlock que los slots: una operación = una transacción, el
// lector nunca ve medio string ni medio struct.
//
// A diferencia de Slots (f64 por índice), aquí el offset es en BYTES
// y el llamador define su layout — es la proyección "cruda" que las
// APIs tipadas no pueden expresar. La misma regla de acceso aplica:
// write exige Write|ReadWrite; read exige Read|ReadWrite.
#pragma once

#include <cstddef>
#include <cstdint>
#include <cstring>
#include <mutex>
#include <string>
#include <vector>

#include "Region.h"

namespace elur::cesm::bytes {

/** Escritura de rango crudo bajo seqlock. offset+n <= byteLength. */
inline bool write(Region &r, size_t offset, const uint8_t *src, size_t n) {
  if (r.access() == Access::Read || offset + n > r.byteLength() ||
      offset + n < offset)
    return false;
  {
    std::lock_guard<std::mutex> lock(r.writeMutex());
    r.seq().fetch_add(1, std::memory_order_release);
    std::memcpy(r.data() + offset, src, n);
    r.seq().fetch_add(1, std::memory_order_release);
  }
  r.cv().notify_all();
  return true;
}

/** Lectura de rango crudo seqlock-consistente. */
inline bool read(const Region &r, size_t offset, uint8_t *dst, size_t n) {
  if (r.access() == Access::Write || offset + n > r.byteLength() ||
      offset + n < offset)
    return false;
  uint64_t s1, s2;
  do {
    s1 = r.seq().load(std::memory_order_acquire);
    std::memcpy(dst, r.data() + offset, n);
    s2 = r.seq().load(std::memory_order_acquire);
  } while (s1 != s2 || (s1 & 1));
  return true;
}

// ── Strings: u32 LE de longitud + UTF-8, en `offset`. ───────────────

/** Escribe `s` como [u32 len][bytes] en offset. Devuelve los bytes
 *  totales escritos (4 + len) o 0 si no cabe / región read-only. */
inline size_t writeString(Region &r, size_t offset, const std::string &s) {
  const size_t total = 4 + s.size();
  if (r.access() == Access::Read || offset + total > r.byteLength() ||
      offset + total < offset)
    return 0;
  {
    std::lock_guard<std::mutex> lock(r.writeMutex());
    r.seq().fetch_add(1, std::memory_order_release);
    uint32_t len = static_cast<uint32_t>(s.size());
    std::memcpy(r.data() + offset, &len, 4);
    std::memcpy(r.data() + offset + 4, s.data(), s.size());
    r.seq().fetch_add(1, std::memory_order_release);
  }
  r.cv().notify_all();
  return total;
}

/** Lee el string en `offset`. Devuelve bytes consumidos (4+len) o 0
 *  si el prefijo declara un largo que excede la región (basura). */
inline size_t readString(const Region &r, size_t offset, std::string &out) {
  if (r.access() == Access::Write || offset + 4 > r.byteLength())
    return 0;
  uint64_t s1, s2;
  uint32_t len;
  // Primera pasada: solo el prefijo — el string puede no caber.
  do {
    s1 = r.seq().load(std::memory_order_acquire);
    std::memcpy(&len, r.data() + offset, 4);
    s2 = r.seq().load(std::memory_order_acquire);
  } while (s1 != s2 || (s1 & 1));
  if (offset + 4 + len > r.byteLength())
    return 0;
  out.resize(len);
  do {
    s1 = r.seq().load(std::memory_order_acquire);
    std::memcpy(&len, r.data() + offset, 4);
    if (offset + 4 + len > r.byteLength())
      return 0;
    std::memcpy(out.data(), r.data() + offset + 4, len);
    s2 = r.seq().load(std::memory_order_acquire);
  } while (s1 != s2 || (s1 & 1));
  return 4 + len;
}

// ── Structs: layout declarativo + packing little-endian ─────────────

enum class FieldKind : uint8_t { F64 = 0, I32 = 1, U8 = 2, STR = 3 };

struct Field {
  FieldKind kind;
  double num = 0;   // f64 | i32 | u8
  std::string str;  // str
};

inline bool fieldKindFromName(const char *name, FieldKind &out) {
  if (!std::strcmp(name, "f64")) { out = FieldKind::F64; return true; }
  if (!std::strcmp(name, "i32")) { out = FieldKind::I32; return true; }
  if (!std::strcmp(name, "u8"))  { out = FieldKind::U8;  return true; }
  if (!std::strcmp(name, "str")) { out = FieldKind::STR; return true; }
  return false;
}

/** Empaca fields según su kind: f64→8B, i32→4B LE, u8→1B,
 *  str→[u32 len][utf8]. `out` queda redimensionado exacto. */
inline bool packStruct(const Field *fields, size_t n,
                       std::vector<uint8_t> &out) {
  size_t total = 0;
  for (size_t i = 0; i < n; ++i) {
    switch (fields[i].kind) {
      case FieldKind::F64: total += 8; break;
      case FieldKind::I32: total += 4; break;
      case FieldKind::U8:  total += 1; break;
      case FieldKind::STR: total += 4 + fields[i].str.size(); break;
      default: return false;
    }
  }
  out.resize(total);
  uint8_t *p = out.data();
  for (size_t i = 0; i < n; ++i) {
    switch (fields[i].kind) {
      case FieldKind::F64: {
        std::memcpy(p, &fields[i].num, 8);
        p += 8;
        break;
      }
      case FieldKind::I32: {
        int32_t v = static_cast<int32_t>(fields[i].num);
        std::memcpy(p, &v, 4);
        p += 4;
        break;
      }
      case FieldKind::U8:
        *p++ = static_cast<uint8_t>(fields[i].num);
        break;
      case FieldKind::STR: {
        uint32_t len = static_cast<uint32_t>(fields[i].str.size());
        std::memcpy(p, &len, 4);
        std::memcpy(p + 4, fields[i].str.data(), len);
        p += 4 + len;
        break;
      }
      default: return false;
    }
  }
  return true;
}

/** Desempaca `len` bytes según `kinds`. Devuelve false si los bytes se
 *  agotan a mitad de campo o un `str` declara largo imposible. */
inline bool unpackStruct(const FieldKind *kinds, size_t n,
                         const uint8_t *data, size_t len,
                         std::vector<Field> &out) {
  out.clear();
  out.reserve(n);
  const uint8_t *p = data;
  const uint8_t *end = data + len;
  for (size_t i = 0; i < n; ++i) {
    Field f;
    f.kind = kinds[i];
    switch (kinds[i]) {
      case FieldKind::F64:
        if (p + 8 > end) return false;
        std::memcpy(&f.num, p, 8);
        p += 8;
        break;
      case FieldKind::I32: {
        if (p + 4 > end) return false;
        int32_t v;
        std::memcpy(&v, p, 4);
        f.num = static_cast<double>(v);
        p += 4;
        break;
      }
      case FieldKind::U8:
        if (p + 1 > end) return false;
        f.num = *p++;
        break;
      case FieldKind::STR: {
        if (p + 4 > end) return false;
        uint32_t slen;
        std::memcpy(&slen, p, 4);
        p += 4;
        if (p + slen > end) return false;
        f.str.assign(reinterpret_cast<const char *>(p), slen);
        p += slen;
        break;
      }
      default: return false;
    }
    out.push_back(std::move(f));
  }
  return true;
}

/** Escribe un struct empacado en `offset` (una transacción seqlock).
 *  Devuelve bytes escritos o 0 (no cabe / read-only / layout vacío). */
inline size_t writeStruct(Region &r, size_t offset, const Field *fields,
                          size_t n) {
  std::vector<uint8_t> buf;
  if (!packStruct(fields, n, buf) || buf.empty())
    return 0;
  return write(r, offset, buf.data(), buf.size()) ? buf.size() : 0;
}

/** Lee un struct en `offset`: el consumidor declara el layout esperado
 *  (los bytes hasta la última string se toman de la región entera —
 *  readString-style no aplica a un blob mixto). Devuelve false si el
 *  layout no casa con el contenido. */
inline bool readStruct(const Region &r, size_t offset,
                       const FieldKind *kinds, size_t n,
                       std::vector<Field> &out) {
  if (offset >= r.byteLength())
    return false;
  std::vector<uint8_t> buf(r.byteLength() - offset);
  if (!read(r, offset, buf.data(), buf.size()))
    return false;
  return unpackStruct(kinds, n, buf.data(), buf.size(), out);
}

} // namespace elur::cesm::bytes
