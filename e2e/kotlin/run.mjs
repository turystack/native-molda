// The Kotlin end-to-end gate: generates every fixture with Molda's own
// `generate()`, run from source, into .work/generated/<fixture>, then runs
// `./gradlew test` here, which compiles the generated code against
// molda-runtime (an included build) and runs the behaviour tests in
// src/test. `--generate-only` stops after generating; `--format` runs ktlint
// (`ktlint()`, on PATH) over every fixture first, and the formatted output must
// build and pass the same tests. Each fixture's generation time goes to
// .work/generation-times.json; one over the budget of e2e/fixtures.mjs fails
// the gate before anything is built.
//
//   node e2e/kotlin/run.mjs [--generate-only] [--format]
import { spawnSync } from 'node:child_process'
import { mkdir, rm } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { createJiti } from 'jiti'

import { fixturesFor, recordGenerationTimes } from '../fixtures.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const molda = path.resolve(here, '../..')
const jiti = createJiti(import.meta.url, {
	alias: {
		'@': path.join(molda, 'src'),
	},
})
const { generate } = await jiti.import(path.join(molda, 'src/generate.ts'))
const { pluginKotlin } = await jiti.import(path.join(molda, 'src/plugins/kotlin/index.ts'))
const { ktlint } = await jiti.import(path.join(molda, 'src/format/formatter.ts'))

// `--format` runs ktlint over every fixture before it is built: the formatted output must build and pass the same tests.
const formatted = process.argv.includes('--format')

/** Each fixture, its package and its facade option (none: the model's): the shared ones and the Kotlin gate's own (e2e/fixtures.mjs). */
const FIXTURES = fixturesFor('kotlin').map((fixture) => ({ ...fixture, name: fixture.kotlinPackage }))

const generated = path.join(here, '.work/generated')
const warnings = []
const times = []

await rm(generated, { force: true, recursive: true })

for (const fixture of FIXTURES) {
	const result = await generate(
		{
			input: { path: path.join(molda, fixture.file) },
			output: { clean: true, path: path.join(generated, fixture.name) },
			...(formatted ? { format: [ktlint()] } : {}),
			plugins: [
				pluginKotlin({
					// The native-ui options are off by default; the gate builds and tests them.
					nativeUI: true,
					packageName: `com.turystack.molda.e2e.${fixture.name}`,
					...(fixture.facade ? { facade: fixture.facade } : {}),
				}),
			],
		},
		{
			logger: {
				info: (message) => console.log(message),
				warn: (message) => warnings.push(`${fixture.name}: ${message}`),
			},
			workingDirectory: molda,
		},
	)

	console.log(`${fixture.name}: ${result.files.length} files${formatted ? ', through ktlint' : ''}`)
	times.push({ fixture: fixture.file, milliseconds: result.milliseconds, module: fixture.name, timings: result.timings })
}

// Each fixture's generation time, held to the budget before anything is built.
await mkdir(path.join(here, '.work'), { recursive: true })
if ((await recordGenerationTimes(path.join(here, '.work'), 'kotlin', times)).length > 0) {
	process.exit(1)
}

for (const warning of warnings) {
	console.log(`warning ${warning}`)
}

if (process.argv.includes('--generate-only')) {
	process.exit(0)
}

const gradle = spawnSync(
	path.join(molda, 'runtime/kotlin/gradlew'),
	['-p', here, '--project-cache-dir', path.join(here, '.work/gradle'), 'test', '--console=plain'],
	{ stdio: 'inherit' },
)

process.exit(gradle.status ?? 1)
