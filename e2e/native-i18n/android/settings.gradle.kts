// The Android half of the native-i18n e2e gate (molda/e2e/native-i18n/run.mjs): the Kotlin Molda generates from
// fixtures/edge-cases.yaml with `nativeI18n = true`, compiled in an Android library against molda-runtime and
// native-i18n's `nativei18n` module, and its JVM unit tests.
pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
    }
}

rootProject.name = "molda-e2e-native-i18n"

include(":words")

// native-i18n's module, built as a project of this build: its build file reads this build's `libs` catalog
// (gradle/libs.versions.toml, the aliases native-ui's catalog gives it, at native-ui's versions).
include(":nativei18n")
project(":nativei18n").projectDir = file("../../../../native-i18n/android/nativei18n")

// com.turystack.molda:molda-runtime resolves to the runtime's own build.
includeBuild("../../../runtime/kotlin")
