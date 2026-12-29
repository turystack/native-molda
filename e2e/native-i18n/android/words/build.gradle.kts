import org.jetbrains.kotlin.gradle.tasks.KotlinCompile

// An Android library of the app: the generated EdgeCases package (run.mjs writes it to .work/android/generated)
// over molda-runtime and native-i18n.
plugins {
    alias(libs.plugins.android.library)
    alias(libs.plugins.kotlin.android)
    alias(libs.plugins.kotlin.serialization)
}

val work = rootProject.file("../.work/android")

android {
    namespace = "com.turystack.molda.e2e.words"
    compileSdk = libs.versions.compileSdk.get().toInt()
    buildToolsVersion = libs.versions.buildTools.get()

    defaultConfig {
        minSdk = libs.versions.minSdk.get().toInt()
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    sourceSets {
        getByName("main").kotlin.srcDir(work.resolve("generated"))
        getByName("test").kotlin.srcDir(work.resolve("generated-test"))
    }

    testOptions {
        unitTests.isReturnDefaultValues = true
    }
}

kotlin {
    // What an app module would set: every generated declaration has an explicit visibility.
    explicitApi()
    compilerOptions {
        jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17)
    }
}

// Generated code compiles without a single warning.
tasks.withType<KotlinCompile>().matching { it.name == "compileDebugKotlin" }.configureEach {
    compilerOptions.allWarningsAsErrors.set(true)
}

dependencies {
    implementation("com.turystack.molda:molda-runtime:0.1.0")
    implementation(project(":nativei18n"))

    testImplementation(libs.junit)
}

tasks.withType<Test>().configureEach {
    // The tests read native-i18n's own string files, as its own JVM tests do: a JVM test cannot load resources.
    systemProperty("nativeI18nResources", rootProject.file("../../../../native-i18n/android/nativei18n/src/main/res").canonicalPath)
    inputs.dir(work.resolve("generated"))
    testLogging {
        events("passed", "failed")
        exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL
    }
}
