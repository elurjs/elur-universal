// repo.maven.apache.org rate-limita por IP compartida en CI (HTTP 429).
// El mirror de Maven Central hospedado en GCS va primero; Central queda
// como fallback para artefactos aún no replicados.
pluginManagement {
    repositories {
        google {
            content {
                includeGroupByRegex("com\\.android.*")
                includeGroupByRegex("com\\.google.*")
                includeGroupByRegex("androidx.*")
            }
        }
        maven { url = uri("https://maven-central.storage-download.googleapis.com/maven2/") }
        mavenCentral()
        gradlePluginPortal()
    }
}
dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        maven { url = uri("https://maven-central.storage-download.googleapis.com/maven2/") }
        mavenCentral()
    }
}

rootProject.name = "Elur Universal"
include(":app")
// T-5: binarios de motor como AAR publicable — libhermesvm.so sale del
// vendored dir de :app y se publica a targets/android/dist/maven para
// que apps consumidoras lo resuelvan como dependencia versionada en vez
// de copiar .so. El repo del framework sigue por sourceSets (dev path).
include(":engines:hermesvm")

// §5 tooling: Macrobenchmark — mide startup macro on-device contra el
// :app instalado (connectedCheck del módulo).
include(":benchmark")
