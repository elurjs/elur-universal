// Entry único: mountApp resuelve la plataforma en build —
// este archivo sirve a todas las plataformas tal cual.
import { mountApp } from "@elurjs/universal/app/mount";
import { createApp } from "./app";

void mountApp(createApp());
