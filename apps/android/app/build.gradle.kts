plugins {
    id("com.android.application")
}

// Set by the GitHub workflow. Without them the app still builds, but unsigned.
val keyFile: String? = System.getenv("ANDROID_KEY_FILE")
val uploadPassword: String? = System.getenv("ANDROID_KEY_PASSWORD")

android {
    namespace = "dev.anchorlight.sparrow"
    compileSdk = 36

    defaultConfig {
        applicationId = "dev.anchorlight.sparrow" // can never change once the app is on Google Play
        minSdk = 26
        targetSdk = 36
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        // Google Play refuses a number it has seen before, so this counts up with every GitHub build.
        versionCode = System.getenv("ANDROID_VERSION_CODE")?.toInt() ?: 1
        versionName = System.getenv("ANDROID_VERSION_NAME") ?: "dev"
    }

    signingConfigs {
        if (keyFile != null) create("upload") {
            storeFile = file(keyFile)
            storePassword = uploadPassword
            keyAlias = "upload"
            keyPassword = uploadPassword
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"))
            signingConfig = signingConfigs.findByName("upload")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    implementation("androidx.activity:activity:1.12.0")
    implementation("androidx.core:core:1.17.0")
    implementation("androidx.webkit:webkit:1.14.0")
    // Notifications through Google's web push, with no Firebase account.
    implementation("org.unifiedpush.android:connector:3.3.6")
    implementation("org.unifiedpush.android:embedded-fcm-distributor:3.1.0")
    androidTestImplementation("androidx.test:runner:1.7.0")
    androidTestImplementation("androidx.test.ext:junit:1.3.0")
}

// The push library asks for the encryption library's server version. This is the one for phones.
configurations.configureEach {
    val tink = "com.google.crypto.tink:tink-android:1.20.0"
    resolutionStrategy {
        force(tink)
        dependencySubstitution { substitute(module("com.google.crypto.tink:tink")).using(module(tink)) }
    }
}
