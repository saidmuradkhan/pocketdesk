plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// Version comes from package.json through the release workflow (-PappVersion=0.3.0).
val appVersion = (project.findProperty("appVersion") as String?) ?: "0.0.0"
val versionParts = appVersion.split(".").map { it.toIntOrNull() ?: 0 } + listOf(0, 0, 0)

// Release signing uses a keystore provided by CI secrets; without it, release builds stay unsigned.
val keystorePath = System.getenv("ANDROID_KEYSTORE_PATH")

android {
    namespace = "io.github.pocketdesk"
    compileSdk = 36

    defaultConfig {
        applicationId = "io.github.pocketdesk"
        minSdk = 24
        targetSdk = 35
        versionCode = versionParts[0] * 10000 + versionParts[1] * 100 + versionParts[2]
        versionName = appVersion
    }

    signingConfigs {
        if (keystorePath != null) {
            create("release") {
                storeFile = file(keystorePath)
                storePassword = System.getenv("ANDROID_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("ANDROID_KEY_ALIAS")
                keyPassword = System.getenv("ANDROID_KEY_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            if (keystorePath != null) signingConfig = signingConfigs.getByName("release")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

kotlin {
    jvmToolchain(17)
}

dependencies {
    // Google's code scanner: scans QR codes through Play services, no camera permission needed.
    implementation("com.google.android.gms:play-services-code-scanner:16.1.0")
}
