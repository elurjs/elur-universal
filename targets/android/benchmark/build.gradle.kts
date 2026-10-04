// §5 tooling — módulo Macrobenchmark (com.android.test): APK de tests
// separado que conduce la app instalada y mide métricas macro (startup
// frío/caliente). Corre con :benchmark:connectedCheck sobre un
// dispositivo/emulador; los resultados van a
// benchmark/build/outputs/macrobenchmark/.
plugins {
    id("com.android.test")
    alias(libs.plugins.kotlin.android)
}

android {
    namespace = "com.elur.benchmark"
    compileSdk {
        version = release(36)
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions { jvmTarget = "17" }

    defaultConfig {
        minSdk = 24
        targetSdk = 36
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        // Emulador + build debuggable: Macrobenchmark aborta por defecto
        // (las cifras no son comparables con hardware real). Es tooling
        // de regresión en CI/emulador — se suprime aquí; para números de
        // producción correr sobre build release en dispositivo físico.
        testInstrumentationRunnerArguments["androidx.benchmark.suppressErrors"] =
            "EMULATOR,DEBUGGABLE"
        // MIUI no entrega broadcasts a apps force-stopped (stock sí), así que
        // el DROP_SHADER_CACHE de profileinstaller resulta en 0. El drop sigue
        // intentándose y funciona en AOSP; en MIUI degrada a warning.
        testInstrumentationRunnerArguments["androidx.benchmark.dropShaders.throwOnFailure"] =
            "false"
    }

    targetProjectPath = ":app"
    experimentalProperties["android.experimental.self-instrumenting"] = true
}

dependencies {
    implementation("androidx.test.ext:junit:1.2.1")
    implementation("androidx.test.uiautomator:uiautomator:2.3.0")
    implementation("androidx.benchmark:benchmark-macro-junit4:1.5.0")
}
