// Cliente web hidratado: registrar las variantes DOM de los módulos
// ambientes es toda la instalación — `hydrateUniversal` los negocia
// (mergeDeclaredModules, ADR-0134) y `persisted()`/`locate()` los
// resuelven vía `whenModule` tras la adopción.
import "@elurjs/kv/web";
import "@elurjs/location/web";
