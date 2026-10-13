# ADR-0173 — Licencias: Apache-2.0 para el código, CC-BY-4.0 + OWFa 1.0 para la especificación, política de marca y DCO

Estado: implementado (2026-10-12). Pendiente la firma material del
OWFa 1.0 por el titular (archivo rellenado, firma y fecha en blanco) y
la publicación del repositorio.

## Contexto

ADR-0172 dejó como pendiente «fuera del repo»: sin `LICENSE` nadie
podía implementar ni usar legalmente la especificación. La auditoría de
dependencias (2026-10-12) verificó que ninguna fuerza la elección:

- Runtime JS: `@elurjs/core` 3.6.2 / `@elurjs/kit` 2.5.1 (MIT, del
  mismo autor; idiomorph 0BSD va empaquetado dentro de kit).
- Motores: QuickJS-NG (MIT), Hermes (MIT) — `libhermesvm.so` es un
  binario versionado en git → su texto viaja junto.
- Layout: Yoga vendorizado en `native/yoga` (MIT) — sus cabeceras
  citaban una `LICENSE` que no existía en el árbol.
- Android: androidx, Material, Coil 3, OkHttp, coroutines, fbjni,
  SoLoader (Apache-2.0). Skia (BSD-3) solo si se habilita.
- Linux: GTK4/GLib/Pango/libsoup-3 (LGPL) enlazado **dinámico** —
  compatible con cualquier licencia propia; si se empaquetan (AppImage)
  hay que distribuir sus textos y permitir sustitución.
- Fuentes DejaVu declaradas por `examples/mareas` y copiadas por el
  build a cuatro artefactos — su licencia exige viajar con cada copia
  y **no había archivo de licencia** junto a los `.ttf`.
- `license` ausente en los cuatro `package.json`.
- El autor es el único contribuidor humano del repo — la elección no
  requiere consentimiento de terceros hoy; con contribuidores externos
  futuros, cambiarla exigiría su acuerdo o el DCO.

## Decisión

1. **Código: Apache License 2.0** — `LICENSE` en la raíz,
   `"license": "Apache-2.0"` en los cuatro `package.json`, y `NOTICE` +
   `THIRD_PARTY_NOTICES.md` en `files` del paquete raíz. Elegida sobre
   MIT por la cesión de patentes y la cláusula de represalia (§3):
   una spec que invita a implementaciones de terceros necesita esa
   garantía, que MIT no da. GPL/LGPL/AGPL descartadas: frenan la
   adopción en móvil y SSR; BSL/Elastic no son open source.
2. **Especificación: CC-BY-4.0 + OWFa 1.0** — el documento maestro se
   publica bajo CC-BY-4.0 (copia, traducción y adaptación con
   atribución) y, para quien **implementa** hosts, el titular adopta el
   OWFa 1.0 (`../LICENSE-SPEC.md`, `../OWFA-1.0-Elur-Universal.md`):
   licencia de copyright para implementar + non-assert de patentes +
   compromiso RAND. Un tercero que escribe un host desde el documento
   no copia código — sin OWFa no tenía ninguna cobertura.
3. **Marca**: `TRADEMARKS.md` — fair use nominativo permitido;
   «compatible con Elur» exige reporte `run-tck` público en verde
   (o fork de un host oficial conforme). Da valor al TCK sin cerrar
   nada. Sin registro de marca por ahora.
4. **Contribuciones: DCO 1.1** — `CONTRIBUTING.md`: `git commit -s`
   (`Signed-off-by` del autor humano) + inbound=outbound por la
   cláusula 5 de Apache-2.0. Más ligero que un CLA; mantiene la
   procedencia limpia para una futura relicenciación.
5. **La licencia de una fuente declarada viaja con los archivos** —
   `cli/font-license.mjs`: el build (gen-host-integration Android y
   Linux, build-ssr, build-ssg) copia junto a cada `src` de fuente todo
   `LICENSE*`/`COPYING*`/`OFL*` del directorio de origen al artefacto.
   `examples/mareas/fonts/LICENSE-DejaVu.txt` añadido; el assets dir ya
   versionado recibe el suyo.
6. **Avisos de terceros**: `NOTICE` (resumen) +
   `THIRD_PARTY_NOTICES.md` (textos verbatim: MIT de Yoga/Hermes/
   QuickJS-NG, 0BSD de idiomorph, BSD-3 de Skia condicional, lista
   Apache-2.0 de Android, nota LGPL de enlace dinámico). `LICENSE` MIT
   restaurada en `native/yoga/` y junto a `libhermesvm.so` — ambas
   copias las exige su licencia.

## Alternativas descartadas

- **MIT también para universal**: coherente con core/kit ya publicados
  (MIT), pero sin cesión de patentes — la pieza que más importa a un
  implementador tercero. core/kit siguen en MIT; la familia queda
  mixta, decisión explícita del autor.
- **Dual MIT OR Apache-2.0**: máxima compatibilidad pero el autor
  eligió Apache-2.0 sola — una sola licencia, patentes incluidas.
- **Campo `license` explícito en las fuentes del manifiesto**: la
  copia automática del archivo de licencia vecino cubre el caso real
  sin ampliar el esquema de `elur.app.json`; si una fuente futura no
  tiene licencia vecina, se declara entonces.
- **CLA en lugar de DCO**: pesa más que el proyecto; el DCO basta para
  procedencia y relicenciación futura por consenso.

## Pendiente

- **Firma del OWFa**: `../OWFA-1.0-Elur-Universal.md` está rellenado
  (especificación 5.9 y sucesivas, nombre y email del titular) pero sin
  firmar ni fechar — la promesa de patentes no es efectiva hasta que el
  titular lo firme y lo publique.
- **Repositorio público** y la fuente del documento bajo VCS
  (`v5-src/` sigue fuera de git) — sin publicar nada de esto, la
  licencia existe pero no la ve nadie.
- **npm/Maven con provenance y firma** (sigue en PENDIENTES §12).
- **Avisos OSS en el APK**: las dependencias Android tienen licencias
  visibles en `THIRD_PARTY_NOTICES.md`, pero el paquete no muestra una
  pantalla de licencias dentro de la app.
