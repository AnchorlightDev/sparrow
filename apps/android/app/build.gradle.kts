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
    implementation("com.google.androidbrowserhelper:androidbrowserhelper:2.8.0")
}
