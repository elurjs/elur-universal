# Avisos de terceros — Elur Universal

Este archivo recoge las licencias de los componentes de terceros que el
proyecto **distribuye** (código vendorizado o binarios). Las dependencias
solo de desarrollo (npm devDependencies) no se distribuyen y no
aparecen aquí.

## Componentes empaquetados

| Componente | Licencia | Dónde |
| --- | --- | --- |
| Taffy 0.14 (motor de layout Flexbox + CSS Grid + Block) | MIT — DioxusLabs / Nico Burns & Taffy contributors | `native/layout-taffy/` (compilado en los hosts nativos y en `layout_oracle` / `layout_oracle.wasm`) |
| Yoga (fallback temporal solo en repo, **no empaquetado por defecto**) | MIT — Facebook, Inc. and its affiliates | `native/yoga/` (`native/yoga/LICENSE`, excluido de paquetes npm y builds por defecto — ADR-0239) |
| Hermes (binario `libhermesvm.so`) | MIT — Meta Platforms, Inc. and affiliates | `targets/android/app/src/main/cpp/hermes-libs/` (su `LICENSE` viaja junto al binario) |
| QuickJS-NG (descargado en build, commit fijado) | MIT — F. Bellard, C. Gordon, B. Noordhuis, S. Ibarra Corretgé | `FetchContent` en `targets/*/CMakeLists.txt` |
| idiomorph (empaquetado dentro de `@elurjs/kit`) | 0BSD | `node_modules/@elurjs/kit/dist/lib/` |
| `@elurjs/core` / `@elurjs/kit` | MIT — Deiver Vasquez | dependencias npm |
| `esbuild` / `tsx` | MIT — Evan Wallace / Hiroki Osame | dependencias npm (toolchain CLI Node.js) |
| Fuentes DejaVu | Bitstream Vera + Arev (ver texto completo) | `examples/mareas/fonts/`; copiadas por el build a `assets/fonts/` (Android), `generated/fonts/` (Linux) y `dist*/fonts/` (web) — cada copia lleva `LICENSE-DejaVu.txt` |
| Skia (solo si se activa `supportsSkia`) | BSD-3-Clause — Google Inc. | `targets/android/app/src/main/cpp/skia-libs/` (no versionado; se incorpora al habilitar el backend) |

## Dependencias del host Android (APK)

Bibliotecas bajo **Apache License 2.0** (texto en `LICENSE` de la raíz):
AndroidX (`core`, `activity`, `annotation`, `window`, `tracing`,
`profileinstaller`, `recyclerview`), Material Components
(`com.google.android.material`), Coil 3 (`io.coil-kt.coil3`), OkHttp,
Kotlin coroutines, `com.facebook.fbjni`, `com.facebook.soloader`.

## Enlace dinámico del host Linux

El host enlaza en tiempo de ejecución contra bibliotecas del sistema:
**GTK 4, GLib, Pango** (LGPL-2.1+), **libsoup 3** (LGPL-2.0+) y
**fontconfig** (licencia MIT-like). No se distribuyen con el proyecto.
Si empaquetas el host con esas bibliotecas (p. ej. AppImage), incluye
sus textos LGPL y permite su sustitución — con enlace dinámico ya se
cumple.

---

## Textos de licencia

### MIT — Taffy

```text
MIT License

Copyright (c) DioxusLabs & Taffy contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### MIT — Hermes / Yoga (fallback temporal)

```text
MIT License

Copyright (c) Meta Platforms, Inc. and affiliates.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### MIT — QuickJS-NG

```text
The MIT License (MIT)

Copyright (c) 2017-2026 Fabrice Bellard
Copyright (c) 2017-2024 Charlie Gordon
Copyright (c) 2023-2026 Ben Noordhuis
Copyright (c) 2023-2026 Saúl Ibarra Corretgé

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### 0BSD — idiomorph

```text
Zero-Clause BSD
=============

Permission to use, copy, modify, and/or distribute this software for
any purpose with or without fee is hereby granted.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL
WARRANTIES WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES
OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE
FOR ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY
DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN
AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT
OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
```

### BSD-3-Clause — Skia (solo si se habilita)

```text
Copyright (c) 2011 Google Inc. All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are
met:

  * Redistributions of source code must retain the above copyright
    notice, this list of conditions and the following disclaimer.

  * Redistributions in binary form must reproduce the above copyright
    notice, this list of conditions and the following disclaimer in
    the documentation and/or other materials provided with the
    distribution.

  * Neither the name of the copyright holder nor the names of its
    contributors may be used to endorse or promote products derived
    from this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
"AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR
PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE COPYRIGHT
OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

### Fuentes DejaVu

Texto completo en `examples/mareas/fonts/LICENSE-DejaVu.txt` (mismo
archivo que el build copia junto a los `.ttf` en cada artefacto).
Condiciones principales: redistribución libre conservando el aviso; si
la fuente se modifica debe renombrarse; no puede venderse suelta.
