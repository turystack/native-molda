import org.jetbrains.kotlin.gradle.dsl.JvmTarget
import org.jetbrains.kotlin.gradle.tasks.KotlinCompile

plugins {
    alias(libs.plugins.kotlin.jvm)
    alias(libs.plugins.kotlin.serialization)
}

// Everything Gradle writes stays in .work, next to the generated sources.
layout.buildDirectory.set(file(".work/build"))


java {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
}

kotlin {
    // What an Android library module of the app would set: every generated declaration has an explicit visibility.
    explicitApi()
    compilerOptions {
        jvmTarget.set(JvmTarget.JVM_17)
        freeCompilerArgs.add("-Xjdk-release=17")
    }
}

sourceSets {
    main {
        // Every package run.mjs generates (e2e/fixtures.mjs), each under .work/generated/<name>.
        kotlin.srcDir(".work/generated")
    }
}

// Generated code compiles without a single warning; the hand-written tests may use deprecated operations.
tasks.named<KotlinCompile>("compileKotlin") {
    compilerOptions.allWarningsAsErrors.set(true)
}

tasks.withType<JavaCompile>().configureEach {
    options.release.set(17)
}

dependencies {
    implementation("com.turystack.molda:molda-runtime:0.1.0")
    // The query helpers (pluginKotlin's `query`, on by default) extend each tag API with molda-query requests.
    implementation("com.turystack.molda:molda-query:0.1.0")

    testImplementation(kotlin("test-junit5"))
    testImplementation(platform(libs.junit.bom))
    testImplementation(libs.junit.jupiter)
    testRuntimeOnly(libs.junit.platform.launcher)
    testImplementation(libs.kotlinx.coroutines.test)
    testImplementation(libs.ktor.client.mock)
}

tasks.test {
    useJUnitPlatform()
    // A regenerated source must rerun the tests.
    inputs.dir(".work/generated")
    testLogging {
        events("failed")
        exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL
    }
}
