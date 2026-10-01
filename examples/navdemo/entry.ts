// Entry único del ejemplo navdemo (ADR-0101): mountApp resuelve
// la plataforma en build; sin wiring por target.

import { mountApp } from "../../src/app/mount";
import { createNavApp } from "./app";

void mountApp(createNavApp());
