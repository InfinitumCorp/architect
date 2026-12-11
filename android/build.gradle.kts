// :\ARCHITECT\ for Android. One module; sources stay in src/, res/ and test/.
//   ./gradlew assembleDebug        -> build/outputs/apk/debug/architect-debug.apk
//   ./gradlew testDebugUnitTest    -> JVM tests for CidIdToken (no device needed)
//   ./gradlew assembleRelease      -> signed when ARCHITECT_KEYSTORE, ARCHITECT_KEYSTORE_PASSWORD,
//                                     ARCHITECT_KEY_ALIAS and ARCHITECT_KEY_PASSWORD are set (never in the repo)
plugins {
    id("com.android.application") version "8.13.2"
}

android {
    namespace = "com.infinitum.architect"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.infinitum.architect"
        minSdk = 24
        targetSdk = 35
        versionCode = 6
        versionName = "0.6.0"
    }

    sourceSets {
        getByName("main") {
            manifest.srcFile("AndroidManifest.xml")
            java.srcDirs("src")
            res.srcDirs("res")
        }
        getByName("test") {
            java.srcDirs("test")
        }
    }

    // The upload key comes from the environment (CI secrets); without it the release build is unsigned.
    val keystore = System.getenv("ARCHITECT_KEYSTORE")?.takeIf { it.isNotBlank() }
    signingConfigs {
        if (keystore != null) {
            create("release") {
                storeFile = file(keystore)
                storePassword = System.getenv("ARCHITECT_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("ARCHITECT_KEY_ALIAS")
                keyPassword = System.getenv("ARCHITECT_KEY_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            if (keystore != null) signingConfig = signingConfigs.getByName("release")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    lint {
        abortOnError = true
    }
}

base {
    archivesName.set("architect")
}

dependencies {
    // Official Amplitude Android SDK (Maven Central). Page views (screen views) and sessions only.
    implementation("com.amplitude:analytics-android:1.37.1")
    // Google Mobile Ads (AdMob) and the User Messaging Platform for consent. Ads stay off until
    // AdsConfig.ADS_ENABLED is true; the banner slot is GONE otherwise.
    implementation("com.google.android.gms:play-services-ads:24.7.0")
    implementation("com.google.android.ump:user-messaging-platform:3.2.0")

    testImplementation("junit:junit:4.13.2")
    // The real org.json: android.jar only has stubs on the JVM.
    testImplementation("org.json:json:20250517")
}

tasks.withType<JavaCompile>().configureEach {
    options.compilerArgs.add("-Xlint:deprecation")
}
