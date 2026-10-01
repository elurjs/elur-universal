plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
}

android {
    namespace = "com.elur.universal"
    compileSdk {
        version = release(36)
    }

    defaultConfig {
        applicationId = "com.elur.universal"
        minSdk = 24
        targetSdk = 36
        versionCode = 1
        versionName = "1.0"

        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"

        ndk {
            abiFilters += listOf("arm64-v8a", "x86_64")
        }

        externalNativeBuild {
            cmake {
                // c++_shared: DT_NEEDED de libhermesvm.so (Hermes V1)
                arguments("-DANDROID_STL=c++_shared")
            }
        }
    }

    buildTypes {
        // ADR-0083: el id real lo lleva release; debug añade el sufijo
        // .dev para que ambos convivan sin colisión de prefs/paquetas.
        debug {
            applicationIdSuffix = ".dev"
        }
        release {
            isMinifyEnabled = false
            // Firma debug = perfil medible on-device (Perfetto/energía);
            // la firma de distribución es responsabilidad del publisher.
            signingConfig = signingConfigs.getByName("debug")
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_11
        targetCompatibility = JavaVersion.VERSION_11
    }
    buildFeatures {
        // U13: BuildConfig.DEBUG gatea la superficie dev (extras de
        // intent, /data/local/tmp, prefs persistidas) — release la cierra.
        buildConfig = true
    }
    kotlinOptions {
        jvmTarget = "11"
    }
    externalNativeBuild {
        cmake {
            path = file("src/main/cpp/CMakeLists.txt")
        }
    }
    packaging {
        jniLibs {
            useLegacyPackaging = true
        }
    }
    testOptions {
        // ModuleRegistry/ElurStateModule llaman android.util.Log — en
        // JVM los stubs de android.* devuelven default en vez de lanzar
        // (los tests JVM cubren lógica, no el logcat).
        unitTests.isReturnDefaultValues = true
    }
    sourceSets {
        named("main") {
            // libhermesvm.so + libfbjni.so (Hermes V1 runtime, HBC 99)
            jniLibs.srcDir("src/main/cpp/hermes-libs")
            // ADR-0078/0103: los bindings Android de los paquetes los
            // emite el bloque gestionado de abajo (elur build) —
            // package dir realpath + /android/src/main/java.
            // BEGIN ELUR MODULE SOURCES (generated — do not edit)
            java.srcDir("../../../packages/i18n/android/src/main/java")
            java.srcDir("../../../packages/kv/android/src/main/java")
            java.srcDir("../../../packages/location/android/src/main/java")
            // END ELUR MODULE SOURCES
        }
        named("test") {
            // U15: corpus común del wire — mismo archivo que valida el
            // encoder TS y la paridad nativa (ADR-0069).
            resources.srcDir("../../../tests/wire")
        }
    }
}

dependencies {
    // libfbjni.so + clases Java (HybridData) — DT_NEEDED de libhermesvm.so
    implementation("com.facebook.fbjni:fbjni:0.7.0")
    // Yoga: yogacore 2.0.1 vendored en cpp/yoga (ADR-0018) — el árbol
    // vive en C++; la dep com.facebook.yoga (aar Java) ya no se usa.
    implementation("com.facebook.soloader:soloader:0.10.5")
    implementation("com.google.android.material:material:1.12.0")
    implementation("androidx.annotation:annotation:1.9.1")
    // ADR-0054 — RecyclerView: host nativo de `list` con renderPolicy
    // "native" (ventana/recycle/bind a nivel item, cero round-trip JS).
    implementation("androidx.recyclerview:recyclerview:1.4.0")
    testImplementation(libs.junit)
    // U13: org.json en JVM para tests del verificador de manifiesto
    // (ElurManifest es Kotlin puro — la API coincide con android).
    testImplementation("org.json:json:20250107")
}
