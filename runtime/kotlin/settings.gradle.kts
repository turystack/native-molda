pluginManagement {
    repositories {
        gradlePluginPortal()
        mavenCentral()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        mavenCentral()
    }
}

rootProject.name = "molda-runtime"

// Server state, the native TanStack Query (ARCHITECTURE.md, "State (phase 2)"): its own artifact, so an app that only
// calls the API never brings it in. Swift keeps it as the MoldaQuery product of the same package.
include("molda-query")
project(":molda-query").projectDir = file("query")

// Realtime events over AWS AppSync Events (ARCHITECTURE.md, "Realtime"): its own artifact, on top of molda-query (the
// lifecycle and connectivity sources, the QueryClient it invalidates). Swift keeps it as the MoldaRealtime product.
include("molda-realtime")
project(":molda-realtime").projectDir = file("realtime")
