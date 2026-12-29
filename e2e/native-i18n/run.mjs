#!/usr/bin/env node
// The native-i18n end-to-end gate: generates fixtures/edge-cases.yaml with `nativeI18n: true` for
// both platforms, builds each against native-i18n itself (../native-i18n, by path) and runs the
// tests that read a label and a validation message in two locales through `TuryWords`.
//
// - iOS: a Swift package in .work/ios (the EdgeCases module, MoldaRuntime, NativeI18n), tested
//   with xcodebuild on an iOS simulator: native-i18n is iOS only, and only Xcode compiles its
//   String Catalog. `MOLDA_IOS_DESTINATION` picks the simulator (default below).
// - Android: a Gradle build in android/ (an Android library compiling the generated Kotlin against
//   molda-runtime and native-i18n's `nativei18n` module), its JVM unit tests run by
//   `testDebugUnitTest`. `JAVA_HOME` must be a JDK 17+ (Android Studio's), `ANDROID_HOME` the SDK
//   (default ~/Library/Android/sdk).
//
//     node e2e/native-i18n/run.mjs [--generate-only] [--only swift|android]
//
// Everything either build writes stays in .work (native-i18n's module included), so the gate
// never writes into native-i18n or native-ui.
import { spawnSync } from 'node:child_process'
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'

import { createJiti } from 'jiti'

const HERE = import.meta.dirname
const ROOT = path.resolve(HERE, '../..')
const WORK = path.join(HERE, '.work')
const NATIVE_I18N = path.resolve(ROOT, '../native-i18n')
const KOTLIN_PACKAGE = 'com.turystack.molda.e2e.words'

const jiti = createJiti(import.meta.url, {
	alias: {
		'@': path.join(ROOT, 'src'),
	},
})
const { generate } = await jiti.import(path.join(ROOT, 'src/generate.ts'))
const { pluginSwift } = await jiti.import(path.join(ROOT, 'src/plugins/swift/index.ts'))
const { pluginKotlin } = await jiti.import(path.join(ROOT, 'src/plugins/kotlin/index.ts'))

const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : undefined
const platforms = only ? [only] : ['swift', 'android']

await rm(path.join(WORK, 'ios/Generated'), { force: true, recursive: true })
await rm(path.join(WORK, 'ios/Tests'), { force: true, recursive: true })
await rm(path.join(WORK, 'android/generated'), { force: true, recursive: true })

const logger = {
	info: () => {},
	warn: () => {},
}

await generate(
	{
		input: { path: path.join(ROOT, 'fixtures/edge-cases.yaml') },
		output: { clean: true, path: path.join(WORK, 'ios/Generated/EdgeCases') },
		plugins: [pluginSwift({ module: 'EdgeCases', nativeI18n: true, nativeUI: true, query: false })],
	},
	{ logger, workingDirectory: ROOT },
)
await generate(
	{
		input: { path: path.join(ROOT, 'fixtures/edge-cases.yaml') },
		output: { clean: true, path: path.join(WORK, 'android/generated') },
		plugins: [pluginKotlin({ nativeI18n: true, nativeUI: true, packageName: KOTLIN_PACKAGE, query: false })],
	},
	{ logger, workingDirectory: ROOT },
)

// Every messageKey of conformance/messages.json, which both platforms' tests read in three languages.
const messages = JSON.parse(await readFile(path.join(ROOT, 'conformance/messages.json'), 'utf8'))
const messageKeys = [...new Set(messages.cases.map((entry) => entry.messageKey))].sort()

// The package's folder is `ios`, not `swift`: a folder is a package's identity, and the runtime's is `swift`.
await cp(path.join(HERE, 'swift/Tests'), path.join(WORK, 'ios/Tests'), { recursive: true })
await writeFile(
	path.join(WORK, 'ios/Tests/WordsTests/MessageKeys.swift'),
	`// Written by molda/e2e/native-i18n/run.mjs from conformance/messages.json — do not edit.\n\nlet conformanceMessageKeys = [\n${messageKeys.map((key) => `    "${key}",`).join('\n')}\n]\n`,
)
await mkdir(path.join(WORK, 'android/generated-test'), { recursive: true })
await writeFile(
	path.join(WORK, 'android/generated-test/MessageKeys.kt'),
	`// Written by molda/e2e/native-i18n/run.mjs from conformance/messages.json — do not edit.\npackage ${KOTLIN_PACKAGE}\n\nval conformanceMessageKeys = listOf(\n${messageKeys.map((key) => `    "${key}",`).join('\n')}\n)\n`,
)
await writeFile(
	path.join(WORK, 'ios/Package.swift'),
	`// swift-tools-version: 6.0
// Written by molda/e2e/native-i18n/run.mjs — do not edit.

import PackageDescription

let package = Package(
    name: "MoldaNativeI18n",
    platforms: [.iOS(.v18)],
    products: [
        .library(name: "EdgeCases", targets: ["EdgeCases"]),
    ],
    dependencies: [
        .package(path: "${path.relative(path.join(WORK, 'ios'), path.join(ROOT, 'runtime/swift'))}"),
        .package(path: "${path.relative(path.join(WORK, 'ios'), NATIVE_I18N)}"),
    ],
    targets: [
        .target(
            name: "EdgeCases",
            dependencies: [
                .product(name: "MoldaRuntime", package: "swift"),
                .product(name: "NativeI18n", package: "native-i18n"),
            ],
            path: "Generated/EdgeCases/EdgeCases",
            swiftSettings: [.swiftLanguageMode(.v6)]
        ),
        .testTarget(
            name: "WordsTests",
            dependencies: [
                "EdgeCases",
                .product(name: "MoldaRuntime", package: "swift"),
                .product(name: "NativeI18n", package: "native-i18n"),
            ],
            path: "Tests/WordsTests",
            swiftSettings: [.swiftLanguageMode(.v6)]
        ),
    ]
)
`,
)

if (process.argv.includes('--generate-only')) {
	console.log(`written to ${WORK}`)
	process.exit(0)
}

/** Runs a command, echoing its output; returns its exit code and output. */
function run(command, args, options) {
	console.log(`\n$ ${command} ${args.join(' ')}`)

	const result = spawnSync(command, args, {
		encoding: 'utf8',
		maxBuffer: 256 * 1024 * 1024,
		...options,
	})
	const output = `${result.stdout ?? ''}${result.stderr ?? ''}`

	process.stdout.write(output)

	return { output, status: result.status ?? 1 }
}

let failed = 0

if (platforms.includes('swift')) {
	const destination = process.env.MOLDA_IOS_DESTINATION ?? 'platform=iOS Simulator,OS=latest,name=iPhone 16 Pro'
	const test = run(
		'xcodebuild',
		['test', '-scheme', 'MoldaNativeI18n', '-destination', destination, '-derivedDataPath', path.join(WORK, 'ios/DerivedData')],
		{ cwd: path.join(WORK, 'ios') },
	)
	const summary = /Test run with (\d+) tests? in (\d+) suites? (passed|failed)[^\n]*/.exec(test.output)

	console.log(`\nxcodebuild test exit code: ${test.status}`)
	console.log(summary ? summary[0] : 'no test summary found')

	if (test.status !== 0 || !summary || summary[3] !== 'passed') failed += 1
}

if (platforms.includes('android')) {
	const gradle = run(
		path.join(ROOT, 'runtime/kotlin/gradlew'),
		['-p', path.join(HERE, 'android'), '--project-cache-dir', path.join(WORK, 'android/gradle'), 'testDebugUnitTest', '--console=plain'],
		{
			env: {
				...process.env,
				ANDROID_HOME: process.env.ANDROID_HOME ?? path.join(homedir(), 'Library/Android/sdk'),
			},
		},
	)

	console.log(`\ngradle testDebugUnitTest exit code: ${gradle.status}`)

	if (gradle.status !== 0) failed += 1
}

process.exit(failed === 0 ? 0 : 1)
