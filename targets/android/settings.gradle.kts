pluginManagement {
    repositories {
        google {
            content {
                includeGroupByRegex("com\\.android.*")
                includeGroupByRegex("com\\.google.*")
                includeGroupByRegex("androidx.*")
            }
        }
        mavenCentral()
        gradlePluginPortal()
    }
}
dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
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
