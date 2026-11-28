plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
}

// The Wear OS app: same package name and same signing key as the phone app (the Data Layer pairs the two by package + signature), same version (web/version.json).
@Suppress("UNCHECKED_CAST")
val webVersion = groovy.json.JsonSlurper().parse(file("../../web/version.json")) as Map<String, Any>
val keystorePath: String? = System.getenv("KEYSTORE_FILE")

android {
    namespace = "com.stepup.wear"
    compileSdk = 34

    defaultConfig {
        applicationId = "com.stepup.app"
        minSdk = 30
        targetSdk = 34
        versionCode = (webVersion["versionCode"] as Number).toInt()
        versionName = webVersion["version"] as String
    }

    signingConfigs {
        create("release") {
            storeFile = file(keystorePath ?: "../app/stepup.keystore")
            storePassword = System.getenv("KEYSTORE_PASSWORD") ?: "distanceanalyzer"
            keyAlias = System.getenv("KEY_ALIAS") ?: "distance"
            keyPassword = System.getenv("KEY_PASSWORD") ?: "distanceanalyzer"
        }
    }

    buildTypes {
        release { signingConfig = signingConfigs.getByName("release") }
        debug { applicationIdSuffix = ".debug" }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
    packaging { resources.excludes += "/META-INF/{AL2.0,LGPL2.1}" }
    lint {
        abortOnError = false
        checkReleaseBuilds = false
    }
}

dependencies {
    implementation(libs.androidx.core.ktx)
    implementation(libs.play.wearable)
    testImplementation(libs.junit)
    testImplementation("org.json:json:20240303") // the Android stub of org.json throws in JVM unit tests
}
