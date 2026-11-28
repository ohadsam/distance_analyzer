plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
}

// One version for everything: web/version.json drives the PWA, the service worker cache and this APK.
@Suppress("UNCHECKED_CAST")
val webVersion = groovy.json.JsonSlurper().parse(file("../../web/version.json")) as Map<String, Any>

// Release signing. Default: the committed shared key (android/app/stepup.keystore), so every APK built from this repo
// has the same signature and installs as an in-place update. A personal side-loaded app has no store account to protect, so
// secrecy is traded for update-compatibility (docs/RELEASING.md). To use a private key instead, set the KEYSTORE_* secrets.
val keystorePath: String? = System.getenv("KEYSTORE_FILE")

android {
    namespace = "com.stepup.app"
    compileSdk = 34

    defaultConfig {
        applicationId = "com.stepup.app"
        minSdk = 26
        targetSdk = 34
        versionCode = (webVersion["versionCode"] as Number).toInt()
        versionName = webVersion["version"] as String
    }

    signingConfigs {
        create("release") {
            storeFile = file(keystorePath ?: "stepup.keystore")
            storePassword = System.getenv("KEYSTORE_PASSWORD") ?: "distanceanalyzer"
            keyAlias = System.getenv("KEY_ALIAS") ?: "distance"
            keyPassword = System.getenv("KEY_PASSWORD") ?: "distanceanalyzer"
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            signingConfig = signingConfigs.getByName("release")
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
        }
        debug { applicationIdSuffix = ".debug" }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
    buildFeatures { buildConfig = true }

    // The web app is the single source of UI: its files are packaged as assets, no copy step, no duplicate.
    sourceSets["main"].assets.srcDir("../../web")

    packaging { resources.excludes += "/META-INF/{AL2.0,LGPL2.1}" }

    lint {
        abortOnError = true
        warningsAsErrors = false
        checkReleaseBuilds = false
    }
}

dependencies {
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.activity)
    implementation(libs.androidx.webkit)
    implementation(libs.androidx.fragment) // play-services-wearable pulls in an old Fragment, which the ActivityResult lint check rejects
    implementation(libs.play.wearable) // the Data Layer: receives the workouts recorded on a Wear OS watch (nothing else of Play Services is used)
    testImplementation(libs.junit)
    testImplementation("org.json:json:20240303") // the Android stub of org.json throws in JVM unit tests: NotifyMath and WidgetMath parse JSON
}
