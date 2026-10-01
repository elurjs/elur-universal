// T-5 (ADR-0103 §7): libhermesvm.so como AAR publicable.
// Los .so salen del vendored dir de :app (una sola fuente); este módulo
// solo los empaqueta — el pin de versión es el de hermes-android
// upstream (260318099.0.2 = HBC 99, ADR-0016).
//
//   ./gradlew :engines:hermesvm:publishAllPublicationsToDistRepository
//   → framework/dist/maven/com/elur/engines/hermesvm/<ver>/
//
// Consumidor: añade maven { url = uri("…/dist/maven") } (o el repo
// remoto cuando exista) + implementation("com.elur.engines:hermesvm:X").
import java.util.Properties

plugins {
    alias(libs.plugins.android.library)
    `maven-publish`
}

val hermesVersion = "260318099.0.2" // pin upstream — debe casar con
// hermes-compiler@260318099.0.2 (mismo HBC 99; desajuste = ABI break).

android {
    namespace = "com.elur.engines.hermesvm"
    compileSdk {
        version = release(36)
    }
    defaultConfig {
        minSdk = 24
    }
    sourceSets {
        named("main") {
            // Única fuente: el vendored dir del host — nada duplicado.
            jniLibs.srcDir("../../app/src/main/cpp/hermes-libs")
        }
    }
    // AGP no expone el componente "release" para publicación sin esto.
    publishing {
        singleVariant("release")
    }
}

publishing {
    repositories {
        maven {
            name = "dist"
            url = uri(rootProject.layout.projectDirectory.dir("../../dist/maven"))
        }
    }
}

afterEvaluate {
    publishing {
        publications {
            create<MavenPublication>("release") {
                groupId = "com.elur.engines"
                artifactId = "hermesvm"
                version = hermesVersion
                from(components["release"])
            }
        }
    }
}
