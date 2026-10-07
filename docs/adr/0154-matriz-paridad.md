# ADR-0154 — Matriz de paridad multi-eje (visual-parity --matrix)

Estado: implementado en tooling + carriles web (2026-10-07); carriles
Android pendientes de dispositivo conectado.

## Contexto

El claim "168/168 paridad geométrica" medía **un punto**: una app
(Mareas), un viewport (390×844), un reloj, un tema, una dirección, una
fontScale. La revisión externa pidió matriz: viewports, fontScale, RTL,
oscuro y diff perceptual en varias pantallas.

## Decisión

`cli/visual-parity.mjs --matrix` corre la misma comparación por carril
(`MATRIX` en el script):

| Carril | Web (Playwright) | Android (adb) |
| --- | --- | --- |
| `vp-320/390/768` | `viewport` | `wm density` derivado del ancho lógico |
| `dark` | `emulateMedia(colorScheme)` | `cmd uimode night` |
| `rtl` | `document.documentElement.dir="rtl"` post-goto* | `settings put global force_rtl` |
| `font-1.3/2.0` | **sin equivalente CSS** — carril `axes:"android"` | `settings put system font_scale` |

\* en `addInitScript` el `documentElement` aún no existe — bug real que
dejaba el carril RTL en no-op silencioso (verificado: ahora espeja 90
nodos).

**Carriles Android-only**: fontScale no tiene equivalente web (CSS no
expone la escala de fuente del SO — px de Elur son absolutas). El gate
de esos carriles no es paridad sino **respuesta del host**: se compara
contra la baseline Android del propio run y un layout que ignora
fontScale es un bug a11y, no una divergencia.

**Perceptual** (`--perceptual`): diff de píxeles web↔android dentro de
una página Chromium (canvas+ImageData, sin deps PNG) normalizando la
captura física del device al tamaño lógico. Métrica informativa —
`--perceptual-tol N%` la convierte en gate.

**Pantallas** (`--screens /,/ruta`): cada carril corre en varias
pantallas — web navega a `new URL(screen, --url)`; Android arranca por
deeplink VIEW `elur://app<screen>` (los extras appAsset/trace/now se
leen en onCreate igual). Golden por carril×pantalla
(`golden-<lane>@<screen>.json`).

**Goldens por carril** (`--golden-dir`): `golden-<lane>.json`
commiteados en `tests/e2e/golden/matrix/` — verificación web en CI sin
dispositivo.

## Consecuencias

- Sin device: carriles Android hacen SKIP explícito (`adb get-state` —
  `adb logcat` *espera* dispositivo y colgaba el runner; timeout 30 s
  en todo `adb` como segunda red de seguridad).
- RTL web emula dirección ambiente por herencia (`dir` en `<html>`);
  nodos con prop `direction` explícita no heredan — igual que Android.
- Dark mode verifica estabilidad geométrica (tema = tokens, no rects);
  la diferencia visible la cubre el diff perceptual con device.
- La verificación web↔android por eje queda pendiente de hardware — el
  tooling está listo y los goldens web ya son gate.
- Hallazgo real al activar la matriz: el carril `dark` era no-op — el
  path SSR+hydrate construía su `DomApplyCtx` a mano y nunca cableaba
  `matchMedia`→`systemColorScheme` ni los sink/source de cookie de tema.
  Se extrajo `installWebThemeEnvironment(doc)` compartido entre
  `createWebApplier` y `hydrateUniversal`; además `data-elur-scheme` se
  mantiene post-hidratación con el esquema *resuelto* (override de
  cookie > sistema). Test: `test-theme-env.test.ts` (jsdom).
