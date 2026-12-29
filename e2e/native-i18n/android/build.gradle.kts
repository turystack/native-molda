// Plugins are declared once, without applying, so both modules resolve the same versions.
plugins {
    alias(libs.plugins.android.library) apply false
    alias(libs.plugins.kotlin.android) apply false
    alias(libs.plugins.kotlin.compose) apply false
    alias(libs.plugins.kotlin.serialization) apply false
}

// Every build folder goes to .work, native-i18n's module included: the gate never writes into native-i18n.
layout.buildDirectory.set(file("../.work/android/build/root"))
subprojects {
    layout.buildDirectory.set(rootProject.file("../.work/android/build/$name"))
}
