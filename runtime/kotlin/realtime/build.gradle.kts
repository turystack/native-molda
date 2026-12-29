import org.jetbrains.kotlin.gradle.dsl.JvmTarget

// com.turystack.molda:molda-realtime, realtime events over AWS AppSync Events on top of molda-query (ARCHITECTURE.md,
// "Realtime"). The Kotlin plugin is already on the build's classpath (the root project applies it), so it is applied
// here by id alone.
plugins {
    id("org.jetbrains.kotlin.jvm")
    // The tests decode an event into a @Serializable type, as an app decodes it into a generated one.
    id("org.jetbrains.kotlin.plugin.serialization")
    `java-library`
}

group = "com.turystack.molda"
version = "0.1.0"

// The runtime's levels: Java 17 bytecode against the Java 17 API.
java {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
    withSourcesJar()
}

kotlin {
    explicitApi()
    compilerOptions {
        jvmTarget.set(JvmTarget.JVM_17)
        freeCompilerArgs.add("-Xjdk-release=17")
    }
}

tasks.withType<JavaCompile>().configureEach {
    options.release.set(17)
}

dependencies {
    // The lifecycle and connectivity sources and the QueryClient it invalidates; the runtime's JSON through it.
    api(project(":molda-query"))

    testImplementation(kotlin("test-junit5"))
    testImplementation(platform(libs.junit.bom))
    testImplementation(libs.junit.jupiter)
    testRuntimeOnly(libs.junit.platform.launcher)
    testImplementation(libs.kotlinx.coroutines.test)
}

tasks.test {
    useJUnitPlatform()
    // RealtimeConformanceTest reads molda/conformance: a changed case must rerun the tests, never leave them up to date.
    inputs.dir("../../../conformance")
    testLogging {
        events("failed")
        exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL
    }
}
