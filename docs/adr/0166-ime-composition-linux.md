# ADR-0166 — IME composition en Linux: GtkIMContext observador en paralelo

Estado: implementado — verificado end-to-end en máquina real (XTest,
`dead_acute`+`e` → `é`): `composition` emite `start`/`update`/`end`,
`input` lleva `composing`, y la escritura programática durante la
composición se difiere y aplica tras `end`.

## Contexto

ADR-0109 define el protocolo composition-safe: el host reporta
`composition` ({phase:"start"|"update"|"end", text}) y marca cada
`input` con `composing`; las escrituras programáticas de `value`
durante composición se difieren (última gana, aplica al `end`). Web lo
implementa con los eventos DOM `compositionstart/update/end`; Android
infiera las fases de `SPAN_COMPOSING` en el `Editable`.

En GTK4 el `GtkIMContext` del `GtkEntry` es **privado**: sus señales de
preedit (`preedit-start`/`preedit-changed`/`preedit-end`/`commit`) no
son observables desde fuera del widget. Sin ellas no hay fases que
reportar — el port directo es imposible.

## Decisión

**IMContext paralelo**: el host crea un `GtkIMMulticontext` propio por
`text-input` con `@composition` attachado y lo alimenta con las mismas
teclas que recibe el entry, desde un `GtkEventControllerKey` en
`GTK_PHASE_CAPTURE` que **nunca traga el evento** (`return FALSE`).

- El IM interno del entry sigue haciendo todo el trabajo visible:
  preedit overlay, commit al buffer, atajos. El nuestro solo **observa**
  para reportar fases y guiar el deferral.
- `focus_in`/`focus_out`/`reset` siguen a los enter/leave del widget;
  `set_cursor_location` = esquina inferior del entry (aproximación —
  el offset del caret exige medir el texto).
- `input` con `composing:true` se emite desde `preedit-changed` con el
  texto = buffer + preedit insertado en la posición del cursor
  (el buffer GTK no contiene el preedit; en web/Android el span en
  composición sí vive en el valor).
- **Orden GTK al cerrar una secuencia**: `preedit-changed("")` →
  `preedit-end` → `commit`. Para no perder el texto comprometido en el
  `end`, `preedit-end` arma un end diferido por idle; si `commit` llega
  en el mismo dispatch (síncrono en IMContextSimple) emite `end` con el
  texto real. Si no llega (cancel), el idle emite `end` con el texto
  del buffer — paridad con Android (`s.toString()` post-commit).
- **Drain del pendiente por idle**: el commit del IM interno puede
  caer antes o después del nuestro en el mismo dispatch; aplicar la
  escritura diferida en `g_idle_add` garantiza que queda por encima de
  ambos commits. Tras aplicar, el cursor va al final
  (`gtk_editable_set_position(-1)`).

## Limitaciones declaradas

- Con módulos IM asíncronos (IBus por D-Bus) el `commit` puede llegar
  en otra iteración que el `preedit-end`; el `end` emitiría texto de
  buffer en vez del commit — degradación aceptable, el deferral sigue
  siendo correcto.
- El popup de candidatas se posiciona en la esquina del entry, no bajo
  el caret exacto.

## Verificación

- Probe `examples/imecomp` (eco `value="PROG"` al primer input
  composing): secuencia completa `start → update("´") →
  input{composing:true} → end("é") → input{é,composing:false} →
  buffer "PROG"` tras el drain — el tramo provisional nunca se pisó.
- Typing normal intacto (teclas pasan sin tragar).
- Harness standalone (`GtkIMContext` + `filter_key`) aislado: orden de
  señales confirmado empíricamente.
