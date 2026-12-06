import java.util.Properties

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
        applicationId = "com.elur.natprobe"
        minSdk = 24
        targetSdk = 36
        versionCode = 1
        versionName = "1.0.0"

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

    // T-6: firma de release — keystore/release.properties (gitignored)
    // o env ELUR_STORE_FILE/ELUR_STORE_PASSWORD/ELUR_KEY_ALIAS/
    // ELUR_KEY_PASSWORD. Sin credenciales, release sigue firmado debug
    // (perfil medible on-device — ADR-0083); la firma real nunca vive
    // en el repo.
    signingConfigs {
        create("release") {
            val props = Properties()
            val propsFile = rootProject.file("keystore/release.properties")
            if (propsFile.exists()) propsFile.inputStream().use { props.load(it) }
            (props.getProperty("storeFile") ?: System.getenv("ELUR_STORE_FILE"))
                ?.let { storeFile = file(it) }
            storePassword =
                props.getProperty("storePassword") ?: System.getenv("ELUR_STORE_PASSWORD")
            keyAlias =
                props.getProperty("keyAlias") ?: System.getenv("ELUR_KEY_ALIAS")
            keyPassword =
                props.getProperty("keyPassword") ?: System.getenv("ELUR_KEY_PASSWORD")
        }
    }

    buildTypes {
        // ADR-0083: el id real lo lleva release; debug añade el sufijo
        // .dev para que ambos convivan sin colisión de prefs/paquetas.
        debug {
            applicationIdSuffix = ".dev"
        }
        release {
            // T-6: -Pelur.minify=true activa R8 + shrinkResources con las
            // keep-rules generadas (proguard-rules-elur.pro — bindings y
            // entry points JNI del shell).
            isMinifyEnabled = (findProperty("elur.minify") as String?) == "true"
            isShrinkResources = (findProperty("elur.minify") as String?) == "true"
            val hasReleaseSigning =
                rootProject.file("keystore/release.properties").exists() ||
                    System.getenv("ELUR_STORE_FILE") != null
            signingConfig = signingConfigs.getByName(
                if (hasReleaseSigning) "release" else "debug"
            )
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro",
                "proguard-rules-elur.pro"
            )
        }
    }

    // T-6: -Pelur.splits=true → APK por ABI + universal; universal
    // queda para distribución directa y los splits para Play/ABI-aware.
    splits {
        abi {
            isEnable = (findProperty("elur.splits") as String?) == "true"
            reset()
            include("arm64-v8a", "x86_64")
            isUniversalApk = true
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
            java.srcDir("../../../packages/camera/android/src/main/java")
            java.srcDir("../../../packages/files/android/src/main/java")
            java.srcDir("../../../packages/i18n/android/src/main/java")
            java.srcDir("../../../packages/kv/android/src/main/java")
            java.srcDir("../../../packages/location/android/src/main/java")
            java.srcDir("../../../packages/microphone/android/src/main/java")
            java.srcDir("../../../packages/permissions/android/src/main/java")
            java.srcDir("../../../packages/secure-storage/android/src/main/java")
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
    // Yoga: yogacore vendored en framework/native/yoga (ADR-0018) — el
    // árbol vive en C++; la dep com.facebook.yoga (aar Java) ya no se usa.
    implementation("com.facebook.soloader:soloader:0.10.5")
    implementation("com.google.android.material:material:1.12.0")
    implementation("androidx.annotation:annotation:1.9.1")
    // androidx explícitas (ADR-0114) — core ya se usaba transitivo vía
    // material/recyclerview (ViewCompat/WindowInsetsCompat): se declara.
    implementation("androidx.core:core:1.16.0")
    // ComponentActivity + OnBackPressedDispatcher: unifica el back
    // legacy (<33) con OnBackInvoked (33+) y el progreso predictivo
    // (34+) en OnBackPressedCallback — elimina el dual-path manual.
    implementation("androidx.activity:activity:1.10.1")
    // WindowMetricsCalculator — viewport inicial eager (onCreate, antes
    // del primer layout); under edge-to-edge bounds == container real.
    implementation("androidx.window:window:1.4.0")
    // Perfetto/systrace sections en el path de commit (Trace.beginSection).
    implementation("androidx.tracing:tracing:1.3.0")
    // Baseline Profiles: instala el perfil en el primer arranque cuando
    // el módulo de benchmark lo genera (Macrobenchmark — tooling §5).
    implementation("androidx.profileinstaller:profileinstaller:1.4.1")
    // Coil 3 (ADR-0115): engine de fetch+decode del path remoto de
    // imágenes — disk cache, okhttp, downsampling al bucket destino.
    // La capa semántica (identidad src+bucket, waiters dedup, budgets,
    // purga por holder) queda en ElurImageService — Coil solo provee
    // fetchRemoteDecoded. data:/assets siguen por el path propio.
    implementation("io.coil-kt.coil3:coil:3.2.0")
    implementation("io.coil-kt.coil3:coil-network-okhttp:3.2.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.10.2")
    // EdDSA puro-Java (ADR-0184): Ed25519 para dispositivos sin provider
    // capaz en el stack JCA — API<33 universal y Conscrypt antiguo (el
    // emulador API 35 no lo trae). Se registra como provider de reserva
    // en ElurCryptoModule; isSupported() sigue midiendo la ruta real.
    implementation("net.i2p.crypto:eddsa:0.3.0")
    // ADR-0054 — RecyclerView: host nativo de `list` con renderPolicy
    // "native" (ventana/recycle/bind a nivel item, cero round-trip JS).
    implementation("androidx.recyclerview:recyclerview:1.4.0")
    testImplementation(libs.junit)
    // U13: org.json en JVM para tests del verificador de manifiesto
    // (ElurManifest es Kotlin puro — la API coincide con android).
    testImplementation("org.json:json:20250107")
    // §5 tooling — instrumentación on-device:
    // UIAutomator conduce el dispositivo; ATF (Accessibility Test
    // Framework de Google, vía espresso-accessibility) valida la
    // jerarquía de Views real en cada check espresso.
    androidTestImplementation("androidx.test.ext:junit:1.2.1")
    androidTestImplementation("androidx.test.espresso:espresso-core:3.6.1")
    androidTestImplementation("androidx.test.espresso:espresso-accessibility:3.6.1")
    androidTestImplementation("androidx.test.uiautomator:uiautomator:2.3.0")
}
