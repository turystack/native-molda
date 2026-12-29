// The customer app on Android. Three sources, none copied:
// - the client Molda generates into generated/kotlin (native-molda.config.ts), compiled by :app;
// - molda-runtime and molda-query, built from molda/runtime/kotlin as an included build;
// - native-ui's library and native-i18n's module, compiled as projects of this build from their own folders
//   (read-only: their build output goes under this folder's build/, see build.gradle.kts).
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
    // native-ui's own versions (AGP, Kotlin, Compose BOM), so its modules build exactly as in its tree.
    versionCatalogs {
        create("libs") {
            from(files("../../../../native-ui/android/gradle/libs.versions.toml"))
        }
    }
}

rootProject.name = "molda-customer-example"

include(":app")

include(":nativeui")
project(":nativeui").projectDir = file("../../../../native-ui/android/nativeui")
include(":nativei18n")
project(":nativei18n").projectDir = file("../../../../native-i18n/android/nativei18n")

// com.turystack.molda:molda-runtime and :molda-query.
includeBuild("../../../runtime/kotlin")
