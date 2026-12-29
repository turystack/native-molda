// The Kotlin e2e gate: compiles what Molda generates from every fixture (into .work/generated, by run.mjs) against
// molda-runtime, built from source as an included build, and runs the behaviour tests in src/test.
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
    // The runtime's own versions, so the gate builds with exactly what the runtime does.
    versionCatalogs {
        create("libs") {
            from(files("../../runtime/kotlin/gradle/libs.versions.toml"))
        }
    }
}

rootProject.name = "molda-e2e-kotlin"

// com.turystack.molda:molda-runtime and :molda-query resolve to ../../runtime/kotlin and its query subproject.
includeBuild("../../runtime/kotlin")
