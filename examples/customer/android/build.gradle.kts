plugins {
    alias(libs.plugins.android.application) apply false
    alias(libs.plugins.android.library) apply false
    alias(libs.plugins.kotlin.android) apply false
    alias(libs.plugins.kotlin.compose) apply false
    // Molda's generated models are @Serializable; the plugin's version is the project's Kotlin.
    id("org.jetbrains.kotlin.plugin.serialization") version "2.1.21" apply false
}

// native-ui and native-i18n are read-only here: every module builds into this folder's build/, never theirs.
subprojects {
    layout.buildDirectory.set(rootProject.layout.projectDirectory.dir("build/$name"))
}
