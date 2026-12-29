#!/usr/bin/env node
// The CLI smoke gate: runs the built `molda` (dist/cli.js, what `pnpm native-molda` runs once installed) as an app
// would, from a project whose node_modules has `@turystack/native-molda` in it, and checks what it wrote and what it said.
//
// 1. A temporary native-molda.config.ts that imports `@turystack/native-molda`, `@turystack/native-molda/swift` and `@turystack/native-molda/kotlin` generates
//    fixtures/cats.yaml for both platforms: exit 0, the Swift and the Kotlin files on disk, a summary
//    line and a line with the time of each phase.
// 2. The README's own native-molda.config.ts, word for word, in the monorepo layout it describes
//    (apps/mobile reading apps/api/openapi/customer.json, here cats.yaml as JSON): it typechecks
//    with tsc against the built declarations, and `native-molda generate` with no --config runs it.
// 3. A broken config (no output) and a missing --config file: exit 1, one clear line each, no stack.
//
//     pnpm build && node e2e/cli/run.mjs
//
// Everything is written under e2e/cli/.work (gitignored), cleaned on every run.
import { spawnSync } from 'node:child_process'
import { access, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { parse } from 'yaml'

const HERE = import.meta.dirname
const ROOT = path.resolve(HERE, '../..')
const WORK = path.join(HERE, '.work')
const CLI = path.join(ROOT, 'dist/cli.js')
const TSC = path.join(ROOT, 'node_modules/.bin/tsc')

let failed = 0

function check(condition, message) {
	console.log(`${condition ? 'ok' : 'FAILED'}  ${message}`)

	if (!condition) failed += 1
}

async function exists(file) {
	try {
		await access(file)
		return true
	} catch {
		return false
	}
}

/** Runs `command` in `directory`; its exit code and everything it printed. */
function run(directory, command, args) {
	const result = spawnSync(command, args, {
		cwd: directory,
		encoding: 'utf8',
	})

	return {
		output: `${result.stdout ?? ''}${result.stderr ?? ''}`.trim(),
		status: result.status,
	}
}

function molda(directory, ...args) {
	return run(directory, process.execPath, [
		CLI,
		...args,
	])
}

if (!(await exists(CLI))) {
	console.log(`FAILED  ${path.relative(ROOT, CLI)} is missing: run pnpm build first`)
	process.exit(1)
}

await rm(WORK, {
	force: true,
	recursive: true,
})
await mkdir(path.join(WORK, 'node_modules/@turystack'), {
	recursive: true,
})
// What `pnpm add -D @turystack/native-molda` leaves in an app: the package, resolved through its `exports` to dist.
await symlink(ROOT, path.join(WORK, 'node_modules/@turystack/native-molda'), 'dir')

// 1. A config of its own, against fixtures/cats.yaml.

const smoke = path.join(WORK, 'smoke')

await mkdir(smoke)
await writeFile(
	path.join(smoke, 'native-molda.config.ts'),
	`import { defineConfig } from '@turystack/native-molda'
import { pluginKotlin } from '@turystack/native-molda/kotlin'
import { pluginSwift } from '@turystack/native-molda/swift'

export default defineConfig({
  input: { path: ${JSON.stringify(path.join(ROOT, 'fixtures/cats.yaml'))} },
  output: { path: './generated', clean: true },
  plugins: [
    pluginSwift({ module: 'Cats', output: 'ios/Sources' }),
    pluginKotlin({ packageName: 'com.acme.cats', output: 'android/src/main/kotlin' }),
  ],
})
`,
)

const generated = molda(smoke, 'generate', '--config', path.join(smoke, 'native-molda.config.ts'))

console.log(`$ node dist/cli.js generate --config .work/smoke/native-molda.config.ts → exit ${generated.status}\n  ${generated.output}`)
check(generated.status === 0, 'generate exits 0')
const [summaryLine, timingLine, ...extraLines] = generated.output.split('\n')

check(/^✓ 2 operations, 5 schemas → \d+ files in generated$/.test(summaryLine ?? ''), 'it prints one summary line')
check(
	/^ {2}config [\d.]+ ms · parse [\d.]+ ms · model [\d.]+ ms · molda\/swift [\d.]+ ms · molda\/kotlin [\d.]+ ms · write [\d.]+ ms · total [\d.]+ ms$/.test(timingLine ?? ''),
	'then one line with the time of each phase, every plugin by name',
)
check(extraLines.length === 0, 'and nothing else')
check(await exists(path.join(smoke, 'generated/ios/Sources/Cats/Types/Cat.swift')), 'the Swift types are written')
check(await exists(path.join(smoke, 'generated/ios/Sources/Cats/Client/CatsApi.swift')), 'the Swift facade is written')
check(await exists(path.join(smoke, 'generated/android/src/main/kotlin/com/acme/cats/Cat.kt')), 'the Kotlin types are written')
check(await exists(path.join(smoke, 'generated/android/src/main/kotlin/com/acme/cats/CatsApi.kt')), 'the Kotlin facade is written')

// 2. The README's config, in the layout it describes.

const readme = await readFile(path.join(ROOT, 'README.md'), 'utf8')
const configs = [...readme.matchAll(/```ts\n(\/\/ native-molda\.config\.ts\n[\s\S]*?)```/g)].map((match) => match[1])

check(configs.length === 1, 'the README has one native-molda.config.ts block')

const mobile = path.join(WORK, 'monorepo/apps/mobile')
const openapi = path.join(WORK, 'monorepo/apps/api/openapi')

await mkdir(mobile, {
	recursive: true,
})
await mkdir(openapi, {
	recursive: true,
})
await writeFile(path.join(openapi, 'customer.json'), JSON.stringify(parse(await readFile(path.join(ROOT, 'fixtures/cats.yaml'), 'utf8'))))
await writeFile(path.join(mobile, 'native-molda.config.ts'), configs[0] ?? '')
await writeFile(
	path.join(mobile, 'tsconfig.json'),
	JSON.stringify({
		compilerOptions: {
			module: 'nodenext',
			moduleResolution: 'nodenext',
			noEmit: true,
			skipLibCheck: true,
			strict: true,
			target: 'ES2022',
			types: [],
		},
		include: [
			'native-molda.config.ts',
		],
	}),
)

const typecheck = run(mobile, TSC, [
	'-p',
	'tsconfig.json',
])

console.log(`$ tsc -p apps/mobile/tsconfig.json → exit ${typecheck.status}${typecheck.output ? `\n  ${typecheck.output}` : ''}`)
check(typecheck.status === 0, "the README's config typechecks against the built declarations")

const fromReadme = molda(mobile, 'generate')

console.log(`$ node dist/cli.js generate (in apps/mobile) → exit ${fromReadme.status}\n  ${fromReadme.output}`)
check(fromReadme.status === 0, "the README's config generates")
check(await exists(path.join(mobile, 'generated/ios/Sources/CustomerApi/Client/CustomerClient.swift')), 'into generated/ios/Sources/CustomerApi')
check(await exists(path.join(mobile, 'generated/android/src/main/kotlin/com/acme/customer/api/CustomerClient.kt')), 'and generated/android/src/main/kotlin/com/acme/customer/api')

// 3. What a broken config says.

const broken = path.join(WORK, 'broken')

await mkdir(broken)
await writeFile(
	path.join(broken, 'native-molda.config.ts'),
	`import { defineConfig } from '@turystack/native-molda'
import { pluginSwift } from '@turystack/native-molda/swift'

export default defineConfig({
  input: { path: './missing.yaml' },
  plugins: [pluginSwift({ module: 'Broken' })],
} as never)
`,
)

const refused = molda(broken, 'generate')

console.log(`$ node dist/cli.js generate (no output in the config) → exit ${refused.status}\n  ${refused.output}`)
check(refused.status === 1, 'a config without output exits 1')
check(
	refused.output === `✗ ${path.join(broken, 'native-molda.config.ts')}: output.path is required: the directory every plugin writes under`,
	'with one line naming the file and what is missing',
)

const missing = molda(broken, 'generate', '--config', 'nowhere.ts')

console.log(`$ node dist/cli.js generate --config nowhere.ts → exit ${missing.status}\n  ${missing.output}`)
check(missing.status === 1, 'a missing --config file exits 1')
check(missing.output === `✗ Config file ${path.join(broken, 'nowhere.ts')} does not exist`, 'with one line naming the file')
check(!(await exists(path.join(broken, 'generated'))), 'and nothing is written')

console.log(`\ncli: ${failed === 0 ? 'every check passed' : `${failed} checks failed`}`)

process.exit(failed === 0 ? 0 : 1)
