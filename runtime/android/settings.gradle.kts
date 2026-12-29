// The Android-only artifact of Molda's runtime: `molda-upload-android`, the WorkManager side of "Background upload"
// (ARCHITECTURE.md). Its own build, so ../kotlin (the JVM runtime) never needs the Android plugin; it takes
// molda-runtime from ../kotlin as an included build. Built with ../kotlin's wrapper:
//
//     ../kotlin/gradlew -p . :molda-upload-android:testDebugUnitTest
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

rootProject.name = "molda-runtime-android"

includeBuild("../kotlin")

include("molda-upload-android")
project(":molda-upload-android").projectDir = file("upload")
