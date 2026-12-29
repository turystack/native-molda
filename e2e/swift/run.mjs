#!/usr/bin/env node
// The Swift end-to-end gate: generates every fixture with Molda (from source)
// into a scratch Swift package, one library target per fixture, adds the
// hand-written behaviour tests, then runs `swift build` and `swift test`.
//
//     node e2e/swift/run.mjs                  # generate, build, test
//     node e2e/swift/run.mjs --generate-only  # generate and write the package
//     node e2e/swift/run.mjs --format         # the same, every module through swift-format first
//
// Each fixture's generation time goes to .work/generation-times.json; one over the budget of e2e/fixtures.mjs
// fails the gate before anything is built.
//
// The package lives in e2e/swift/.work (gitignored); its .build cache is kept
// between runs, everything else is written again.
import { spawnSync } from 'node:child_process'
import { cp, mkdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { createJiti } from 'jiti'

import { fixturesFor, recordGenerationTimes } from '../fixtures.mjs'

const HERE = import.meta.dirname
const ROOT = path.resolve(HERE, '../..')
const WORK = path.join(HERE, '.work')

/** Each fixture and the Swift module it becomes: the shared ones and the Swift gate's own (e2e/fixtures.mjs). */
const MODULES = fixturesFor('swift')

const jiti = createJiti(import.meta.url, {
	alias: {
		'@': path.join(ROOT, 'src'),
	},
})
const { generate } = await jiti.import(path.join(ROOT, 'src/index.ts'))
const { pluginSwift } = await jiti.import(
	path.join(ROOT, 'src/plugins/swift/index.ts'),
)
const { swiftFormat } = await jiti.import(path.join(ROOT, 'src/format/formatter.ts'))

const generateOnly = process.argv.includes('--generate-only')
// `--format` runs Xcode's swift-format over every module before it is built: the formatted output must build and
// pass the same tests.
const formatted = process.argv.includes('--format')

await mkdir(WORK, {
	recursive: true,
})
await rm(path.join(WORK, 'Generated'), {
	force: true,
	recursive: true,
})
await rm(path.join(WORK, 'Tests'), {
	force: true,
	recursive: true,
})

const warnings = []
const times = []
const logger = {
	info: () => {},
	warn: (message) => warnings.push(message),
}

for (const { facade, file: fixture, module } of MODULES) {
	const result = await generate(
		{
			input: {
				path: path.resolve(ROOT, fixture),
			},
			output: {
				clean: true,
				path: path.join(WORK, 'Generated', module),
			},
			...(formatted
				? {
						format: [
							swiftFormat(),
						],
					}
				: {}),
			plugins: [
				pluginSwift({
					module,
					// The native-ui options are off by default; the gate builds and tests them.
					nativeUI: true,
					...(facade
						? {
								facade,
							}
						: {}),
				}),
			],
		},
		{
			logger,
			workingDirectory: WORK,
		},
	)

	console.log(
		`generated ${fixture} → ${module}: ${result.files.length} files, ${result.document.schemas.length} schemas, ${result.document.operations.length} operations`,
	)
	times.push({
		fixture,
		milliseconds: result.milliseconds,
		module,
		timings: result.timings,
	})
}

// Each fixture's generation time, held to the budget before anything is built.
const overBudget = await recordGenerationTimes(WORK, 'swift', times)

if (overBudget.length > 0) {
	process.exit(1)
}

for (const warning of warnings) {
	console.log(`warning: ${warning}`)
}

await cp(path.join(HERE, 'Tests'), path.join(WORK, 'Tests'), {
	recursive: true,
})

const runtime = path.relative(WORK, path.join(ROOT, 'runtime/swift'))
const runtimeProduct = '.product(name: "MoldaRuntime", package: "swift")'
// The query helpers (pluginSwift's `query`, on by default) extend each tag API with MoldaQuery requests.
const queryProduct = '.product(name: "MoldaQuery", package: "swift")'
const targets = MODULES.map(
	({ module }) => `        .target(
            name: "${module}",
            dependencies: [${runtimeProduct}, ${queryProduct}],
            path: "Generated/${module}/${module}",
            swiftSettings: [.swiftLanguageMode(.v6)]
        ),`,
).join('\n')

await writeFile(
	path.join(WORK, 'Package.swift'),
	`// swift-tools-version: 6.0
// Written by molda/e2e/swift/run.mjs — do not edit.

import PackageDescription

let package = Package(
    name: "MoldaEndToEnd",
    platforms: [.iOS(.v17), .macOS(.v14)],
    dependencies: [
        .package(path: "${runtime}"),
    ],
    targets: [
${targets}
        .testTarget(
            name: "BehaviourTests",
            dependencies: [${MODULES.map(({ module }) => `"${module}"`).join(', ')}, ${runtimeProduct}, ${queryProduct}],
            path: "Tests/BehaviourTests",
            swiftSettings: [.swiftLanguageMode(.v6)]
        ),
    ]
)
`,
)

if (generateOnly) {
	console.log(`package written to ${WORK}`)
	process.exit(0)
}

/** Runs a command in the package, echoing its output; returns its exit code and output. */
function run(command, args) {
	console.log(`\n$ ${command} ${args.join(' ')}`)

	const result = spawnSync(command, args, {
		cwd: WORK,
		encoding: 'utf8',
		maxBuffer: 256 * 1024 * 1024,
	})
	const output = `${result.stdout ?? ''}${result.stderr ?? ''}`

	process.stdout.write(output)

	return {
		output,
		status: result.status ?? 1,
	}
}

const build = run('swift', [
	'build',
	'--build-tests',
])
const buildWarnings = new Set(
	build.output
		.split('\n')
		.filter(
			(line) => line.includes('warning:') && line.includes('/Generated/'),
		),
)

console.log(
	`\nswift build exit code: ${build.status}; warnings in generated code: ${buildWarnings.size}`,
)

if (build.status !== 0) {
	process.exit(build.status)
}

const test = run('swift', [
	'test',
])
const summary =
	/Test run with (\d+) tests? in (\d+) suites? (passed|failed)[^\n]*/.exec(
		test.output,
	)
const failures = test.output
	.split('\n')
	.filter((line) => line.includes('✘ Test') && !line.includes('with'))

console.log(`\nswift test exit code: ${test.status}`)
console.log(summary ? summary[0] : 'no test summary found')

if (failures.length > 0) {
	console.log(`failed tests: ${failures.length}`)
}

process.exit(test.status)
