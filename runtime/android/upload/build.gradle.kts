plugins {
    alias(libs.plugins.android.library)
    alias(libs.plugins.kotlin.android)
}

group = "com.turystack.molda"
version = "0.1.0"

android {
    namespace = "com.turystack.molda.upload"
    compileSdk = libs.versions.compileSdk.get().toInt()
    buildToolsVersion = libs.versions.buildTools.get()

    defaultConfig {
        minSdk = libs.versions.minSdk.get().toInt()
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    testOptions {
        unitTests.isReturnDefaultValues = true
    }
}

kotlin {
    explicitApi()
    compilerOptions {
        jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17)
    }
}

dependencies {
    // molda-runtime comes from ../kotlin (an included build): UploadRunner, the policy and the types.
    api("com.turystack.molda:molda-runtime:0.1.0")
    api(libs.work.runtime.ktx)

    testImplementation(libs.junit)
}
