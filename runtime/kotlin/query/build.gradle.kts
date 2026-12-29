import org.jetbrains.kotlin.gradle.dsl.JvmTarget

// com.turystack.molda:molda-query, server state on top of molda-runtime (ARCHITECTURE.md, "State (phase 2)"). The
// Kotlin plugin is already on the build's classpath (the root project applies it), so it is applied here by id alone.
plugins {
    id("org.jetbrains.kotlin.jvm")
    // GeneratedHelperTest's RoleList is @Serializable, as a generated answer is.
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
    // Generated helpers see the runtime's types (MoldaException, Field) through this artifact.
    api(project(":"))

    testImplementation(kotlin("test-junit5"))
    testImplementation(platform(libs.junit.bom))
    testImplementation(libs.junit.jupiter)
    testRuntimeOnly(libs.junit.platform.launcher)
    testImplementation(libs.kotlinx.coroutines.test)
}

tasks.test {
    useJUnitPlatform()
    // QueryScenarioTest reads molda/conformance: a changed case must rerun the tests, never leave them up to date.
    inputs.dir("../../../conformance")
    testLogging {
        events("failed")
        exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL
    }
}
