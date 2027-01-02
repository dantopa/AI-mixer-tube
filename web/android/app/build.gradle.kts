import com.android.build.api.dsl.ApplicationExtension
import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.plugin.compose")
    id("com.chaquo.python")
}

/** What is not in the repository: a line in local.properties, or a variable of the environment. */
fun own(name: String): String? {
    val file = rootProject.file("local.properties")
    val lines = Properties().apply { if (file.exists()) file.inputStream().use(::load) }
    return lines.getProperty("bagracho.$name") ?: System.getenv("BAGRACHO_${name.uppercase()}")
}

// Where the web app is published: what this one opens.
val page = (own("page") ?: error("Falta bagracho.page=https://... en local.properties: la dirección de Bagracho")).trimEnd('/')
val key = own("password")

configure<ApplicationExtension> {
    namespace = "app.bagracho"
    compileSdk {
        version = release(37) { minorApiLevel = 2 }
    }

    defaultConfig {
        applicationId = "app.bagracho"
        minSdk = 26
        // Not 37 yet: from there on, talking to another app of the same phone may take one more permission.
        targetSdk = 36
        versionCode = 3
        versionName = "1.0.2"
        // The phone's. For the emulator, -Pabi=x86_64.
        ndk { abiFilters += providers.gradleProperty("abi").getOrElse("arm64-v8a").split(",") }
        externalNativeBuild { cmake { targets("qjs_exe"); arguments("-DCMAKE_BUILD_TYPE=Release") } }

        buildConfigField("String", "PAGE", "\"$page\"")
        // The app says which page is its own, and the page which app (public/.well-known/assetlinks.json): that is what makes
        // the browser show it with nothing around.
        resValue(
            "string",
            "asset_statements",
            """[{"relation":["delegate_permission/common.handle_all_urls"],"target":{"namespace":"web","site":"$page"}}]"""
                .replace("\"", "\\\""),
        )
        resValue("string", "page", page)
    }

    signingConfigs {
        if (key != null) {
            create("owner") {
                storeFile = rootProject.file("signing.p12")
                storeType = "pkcs12"
                storePassword = key
                keyAlias = "bagracho"
                keyPassword = key
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            signingConfig = signingConfigs.findByName(if (key != null) "owner" else "debug")
        }
    }

    buildFeatures {
        buildConfig = true
        compose = true
        resValues = true
    }

    externalNativeBuild {
        cmake {
            path = file("src/main/cpp/CMakeLists.txt")
            version = "3.31.6"
        }
    }

    // Unpacked when it is installed: a program inside the package could not be run.
    packaging { jniLibs { useLegacyPackaging = true } }
}

chaquopy {
    defaultConfig {
        version = "3.13"
        pip {
            install("-r", "requirements.txt")
        }
    }
    sourceSets {
        getByName("main") {
            // The same fisherman as in a computer.
            srcDir("../../plugins/youtube")
            exclude("test_*", "*.md", "*.sh", "**/__pycache__/**")
        }
    }
}

dependencies {
    implementation(platform("androidx.compose:compose-bom:2026.12.00"))
    implementation("androidx.compose.material3:material3")
    implementation("androidx.activity:activity-compose:1.13.1")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.11.1")
    implementation("androidx.core:core-splashscreen:1.2.0")
    implementation("com.google.androidbrowserhelper:androidbrowserhelper:2.8.0")

    // The same two, and as they were, in the Android app before this one.
    implementation("com.squareup.okhttp3:okhttp:5.5.0")
    implementation("com.github.maxrave-dev:PipePipeExtractor:f8982ca9e7")
    implementation("com.github.maxrave-dev:BravePipeExtractor:0fcaf19ecc") { exclude(group = "com.github.evermind-zz") }
}

configurations.matching { it.name.endsWith("RuntimeClasspath") || it.name.endsWith("CompileClasspath") }.configureEach {
    // One brings protobuf whole and the other the small one: they are the same classes.
    exclude(group = "com.google.protobuf", module = "protobuf-java")
    // A door to Rhino that Android does not have.
    exclude(group = "org.mozilla", module = "rhino-engine")
    // Each one asks for its own commit, and the older one lacks what the other uses.
    resolutionStrategy.force("com.github.TeamNewPipe:nanojson:c7a6c1c08d16b6d5ecded34758e6415e07be2166")
}
