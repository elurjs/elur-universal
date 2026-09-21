// App activa para los targets — cambiar el import para otra demo.
// El composition root recibe AppResult (unión routed|documento): el
// entry decide ScreenHost vs renderIR por `"router" in app`.

import type { AppResult } from "../src/router/screen-host";
import { createFeedStressApp } from "./feedstress/app";

export function createApp(): AppResult {
    return createFeedStressApp();
}
