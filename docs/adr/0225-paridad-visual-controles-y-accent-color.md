# ADR-0225 — Paridad visual de controles entre plataformas: `accentColor` en el IR, neutralización completa del cromo de inputs y tokens de diseño del adaptador A2UI

Fecha: 2026-11-27 · Estado: aceptado

## Contexto

La validación en vivo del mismo documento A2UI en Web + Linux + Android (HabitFlow,
`rev=7`) mostró divergencias visuales que no eran errores de layout sino de
materialización de controles — el oráculo Yoga no las puede ver porque no ejecuta
los widgets:

1. **`<slider>` en Linux ignoraba la prop `value`** (el aplicador solo escuchaba
   `progress`); Android y Web aceptan ambas. La bolita quedaba en 0 con el
   modelo en otro valor — divergencia funcional, no estética.
2. **`text-input` en Linux heredaba el fondo del tema oscuro del escritorio**
   (Mint-Y-Dark/Adwaita-dark): `BASE_CSS` neutralizaba borde y sombra del
   `GtkEntry` pero no `background`, quedando texto `#111` sobre caja `#2b2b2b`
   ilegible. Web ya aplicaba `background:transparent` (ADR-0125); Linux no.
3. **Web caía en la serif de fábrica del navegador** (Times) al no existir
   `font-family` base, mientras Android (Roboto) y Linux (sans del sistema)
   usan sans — el mismo texto se veía de otra familia en cada plataforma.
4. **Android materializaba `text-input` con el cromo Material** (underline del
   `EditText`) — único backend que no neutralizaba el widget (ADR-0125).
5. **El color de acento de los controles interactivos no era controlable**:
   `SeekBar`/`CheckBox` en Android salían con el morado Material `#6750A4` y
   los equivalentes en Web/GTK con el azul del tema, sin clave IR para
   unificarlos.
6. **El adaptador A2UI no emitía tokens visuales**: A2UI es semántico puro
   (sin `style`), así que `Button` quedaba como texto plano sin fondo,
   `TextField` sin caja ni borde, y cada plataforma mostraba el residuo de su
   widget nativo — tres aspectos distintos para el mismo componente.

## Decisión

1. **`accentColor` como clave aditiva de `StyleKey`** (sin bump de
   `IR_VERSION` — los backends que no la implementan la ignoran, igual que
   otras keys visuales aditivas):
   - Web: `accent-color` CSS (gratis por la serialización genérica
     `el.style[key]` — cubre `<input type=range>` y checkbox nativos).
   - Android: `progressTintList`/`thumbTintList` en `SeekBar`,
     `buttonTintList` en `CompoundButton`.
   - Linux: reglas CSS por nodo sobre `scale` (`trough highlight`/`slider`),
     `checkbutton` (`check:checked`) y `switch` (`trough`).
2. **Linux `<slider>` acepta `value` además de `progress`** — paridad con
   Android/Web; ambas claves escriben `gtk_range_set_value`.
3. **Neutralización completa del cromo de inputs** (completa ADR-0125):
   - Linux `BASE_CSS`: `entry`/`textview` con `background: none`.
   - Android `ElurEditText`: `background = null` en construcción — el fondo,
     borde y padding los pinta el estilo del documento como en web/Linux.
4. **`font-family` base web**: `system-ui` en `html` dentro de
   `ELUR_BASE_CSS` — misma familia sans del sistema en las tres plataformas.
5. **Tokens de diseño del adaptador A2UI** (`src/sdui/a2ui.ts`) — el lowering
   materializa el design system por defecto del dialecto, idéntico en las
   tres plataformas:
   - Acento único `#2563EB` (azul) para `Button`/`Slider`/`CheckBox`.
   - `Button`: fondo de acento, `borderRadius` pill, texto blanco propagado a
     los nodos `Text` descendientes (A2UI `Text` no tiene prop de color — sin
     propagación el label quedaría oscuro sobre el acento en Android, donde el
     color no hereda por CSS).
   - `TextField`/`DateTimeInput`: caja unificada (`borderWidth` 1,
     `borderColor` `#C6CBD6`, `borderRadius` 8, fondo blanco, padding 12×8).
   - `Slider`/`CheckBox`: `accentColor` de acento.

## Consecuencias

- Aditivo en protocolo: no cambian opcodes, `IR_VERSION` (10), `DL_ABI_VERSION`
  ni el wire — un backend viejo simplemente no tiñe el control.
- Los documentos SDUI/A2UI existentes no cambian de aspecto salvo los
  controles A2UI (que ganan el aspecto de design system intencional) y los
  `text-input` sin estilo en Android/Linux-dark (que pasan de cromo nativo
  inconsistente a transparente consistente — filosofía ADR-0125 ya vigente
  en web).
- La paridad exacta de forma del control (thumb redondo vs cuadrado, grosor
  de track) sigue siendo del widget nativo — el contrato unifica color,
  tipografía, caja y fondo, no reimplementa el dibujo del control.
- El language server (`elur-language-server`) debe añadir `accentColor` a su
  copia del vocabulario de estilos en su próximo release.
