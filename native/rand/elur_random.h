// native/rand/elur_random.h — fuente de entropía CSPRNG compartida por
// los hosts nativos (ADR-0198).
//
// POSIX: /dev/urandom (Linux y Android API 24+; disponible al boot).
// No usa <random>/rand(): ambos son predecibles. Header-only para que
// Android (bridge QJS y Hermes) y Linux lo incluyan sin tocar sus
// respectivos CMake más allá del include dir de native/.

#pragma once

#include <cerrno>
#include <cstddef>
#include <cstdint>
#include <fcntl.h>
#include <unistd.h>

namespace elur {

/** Llena `buf` con bytes de una fuente CSPRNG del SO. `false` = el host
 *  no tiene entropía disponible (nunca devuelve bytes parciales). */
inline bool randomFill(std::uint8_t *buf, std::size_t len) {
    if (buf == nullptr && len != 0) return false;
    std::size_t off = 0;
    // /dev/urandom funciona en Linux y Android desde el primer boot y
    // evita depender de la declaración de getrandom() en bionic (API
    // 24). Es la misma fuente que SecureRandom.
    const int fd = ::open("/dev/urandom", O_RDONLY | O_CLOEXEC);
    if (fd < 0) return false;
    while (off < len) {
        const ssize_t n = ::read(fd, buf + off, len - off);
        if (n > 0) {
            off += static_cast<std::size_t>(n);
            continue;
        }
        if (n < 0 && errno == EINTR) continue;
        ::close(fd);
        return false;
    }
    ::close(fd);
    return true;
}

} // namespace elur
