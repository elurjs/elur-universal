// Entry Android — corre dentro de QuickJS-ng vía elurApp.js.
// El composition root es mountEmbeddedApp (ADR-0070): monta ScreenHost
// (routed) o reconciler (documento) e instala los handlers reservados
// __elur_* (back, swipe, deeplink). La cap native-list la declara el
// host en versions().caps — nunca se asume por plataforma.

import { mountEmbeddedApp } from "../../src/app/embedded";
import { createApp } from "../../examples/app";

const { host } = mountEmbeddedApp(createApp());
host.flush();
