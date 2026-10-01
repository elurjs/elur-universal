// Entry único del ejemplo feedstress (ADR-0101): mountApp resuelve
// la plataforma en build; sin wiring por target.

import { mountApp } from "../../src/app/mount";
import { createFeedStressApp } from "./app";

void mountApp(createFeedStressApp());
