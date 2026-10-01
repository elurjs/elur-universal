// Entry único del ejemplo uiwk (ADR-0101): mountApp resuelve
// la plataforma en build; sin wiring por target.

import { mountApp } from "../../src/app/mount";
import { createUiwkApp } from "./app";

void mountApp(createUiwkApp());
