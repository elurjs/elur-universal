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
    signing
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
        // T-9/ADR-0104 — repo remoto por env: publishable sin editar el
        // build (Sonatype/Maven Central staging, GitHub Packages, …).
        //   ELUR_MAVEN_URL       URL del repositorio de release
        //   ELUR_MAVEN_USER/PASS credenciales (opcional según repo)
        //   ELUR_MAVEN_NAME      nombre del repo (default "remote")
        // Con URL presente el repo se registra como "remote" —
        //   ./gradlew :engines:hermesvm:publishAllPublicationsToRemoteRepository
        val remoteUrl = System.getenv("ELUR_MAVEN_URL")
        if (!remoteUrl.isNullOrBlank()) {
            maven {
                name = System.getenv("ELUR_MAVEN_NAME") ?: "remote"
                url = uri(remoteUrl)
                val u = System.getenv("ELUR_MAVEN_USER")
                val p = System.getenv("ELUR_MAVEN_PASSWORD")
                if (!u.isNullOrBlank()) {
                    credentials {
                        username = u
                        password = p
                    }
                }
            }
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
                // POM mínimo exigido por Maven Central (name/desc/url/
                // licenses/developers/scm — sin esto el upload rebota).
                pom {
                    name.set("Elur Hermes VM")
                    description.set("libhermesvm.so empaquetada como AAR — " +
                            "pin upstream hermes-android $hermesVersion (HBC 99)")
                    url.set("https://github.com/elur/elur-universal")
                    licenses {
                        license {
                            name.set("MIT")
                            url.set("https://opensource.org/licenses/MIT")
                        }
                    }
                    developers {
                        developer {
                            id.set("elur")
                            name.set("Elur Universal")
                        }
                    }
                }
            }
        }
    }
    // Firma GPG opt-in por env (Maven Central la exige): la clave ASCII
    // viaja en ELUR_GPG_KEY / ELUR_GPG_PASSWORD — nunca en el repo.
    if (!System.getenv("ELUR_GPG_KEY").isNullOrBlank()) {
        signing {
            useInMemoryPgpKeys(
                    System.getenv("ELUR_GPG_KEY"),
                    System.getenv("ELUR_GPG_PASSWORD") ?: "")
            sign(publishing.publications["release"])
        }
    }
}
