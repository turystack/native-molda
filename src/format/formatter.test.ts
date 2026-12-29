import { spawnSync } from 'node:child_process'
import {
	access,
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	rm,
	stat,
	writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { describeTimings, generate } from '@/generate.js'

import { validateConfig } from '@/config/load-config.js'
import {
	FORMAT_DIRECTORY,
	type Formatter,
	ktlint,
	swiftFormat,
} from '@/format/formatter.js'
import type { MoldaDocument } from '@/model/types.js'
import type { Logger, Plugin } from '@/plugin/types.js'
import { GENERATED_HEADER, MANIFEST_FILE } from '@/plugin/write-output.js'
import { pluginKotlin } from '@/plugins/kotlin/index.js'
import { pluginSwift } from '@/plugins/swift/index.js'

const FIXTURES = path.resolve(import.meta.dirname, '../../fixtures')

const silent: Logger = {
	info: () => undefined,
	warn: () => undefined,
}

// A formatter of the test's own: it logs what it was given, then rewrites `struct` as `STRUCT`
// (`format`), exits 3 after printing (`fail`), deletes its files (`delete`), or rewrites them and
// exits 1 printing ktlint's line for a violation it cannot fix (`unfixable`) or a file it cannot
// parse (`unparsable`).
const FAKE_FORMATTER = `import { appendFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
const [mode, log, ...files] = process.argv.slice(2)
appendFileSync(log, JSON.stringify({ cwd: process.cwd(), files }) + '\\n')
if (mode === 'fail') {
	console.error('Unexpected token at Cat.swift:1\\nsecond line')
	process.exit(3)
}
for (const file of files) {
	if (mode === 'delete') rmSync(file)
	else writeFileSync(file, readFileSync(file, 'utf8').replaceAll('struct', mode === 'unparsable' ? 'BROKEN' : 'STRUCT'))
}
if (mode === 'unfixable') {
	console.log(files[0] + ':1:141: Exceeded max line length (140) (cannot be auto-corrected) (standard:max-line-length)')
	process.exit(1)
}
if (mode === 'unparsable') {
	console.log(files[0] + ':1:9: Not a valid Kotlin file (1:9 expecting ")") ()')
	process.exit(1)
}
`

let directory: string
let script: string

beforeAll(async () => {
	directory = await mkdtemp(path.join(tmpdir(), 'molda-format-'))
	script = path.join(directory, 'fake-formatter.mjs')
	await writeFile(script, FAKE_FORMATTER)
})

afterAll(async () => {
	await rm(directory, {
		force: true,
		recursive: true,
	})
})

/** One Swift file per schema, a Kotlin file and a README. */
function plugin(count?: number): Plugin {
	return {
		generate(document: MoldaDocument) {
			const names =
				count === undefined
					? document.schemas.map((schema) => schema.name)
					: Array.from(
							{
								length: count,
							},
							(_, index) => `Schema${index}`,
						)

			return [
				...names.map((name) => ({
					content: `struct ${name} {}`,
					path: `Sources/Api/${name}.swift`,
				})),
				{
					content: 'data class Cat(val name: String) // struct',
					path: 'kotlin/Cat.kt',
				},
				{
					content: '# struct stays\n',
					path: 'README.md',
				},
			]
		},
		name: 'fake',
	}
}

function fake(mode: string, log: string): Formatter {
	return {
		command: [
			process.execPath,
			script,
			mode,
			log,
		],
		extensions: [
			'.swift',
		],
		name: 'fake-format',
	}
}

async function exists(file: string): Promise<boolean> {
	return access(file).then(
		() => true,
		() => false,
	)
}

async function snapshot(root: string): Promise<Record<string, string>> {
	const entries = await readdir(root, {
		recursive: true,
		withFileTypes: true,
	})
	const files: Record<string, string> = {}

	for (const entry of entries.filter((candidate) => candidate.isFile())) {
		const file = path.join(entry.parentPath, entry.name)

		files[path.relative(root, file)] = await readFile(file, 'utf8')
	}

	return files
}

async function runs(log: string): Promise<
	{
		cwd: string
		files: string[]
	}[]
> {
	return (await readFile(log, 'utf8'))
		.trim()
		.split('\n')
		.map((line) => JSON.parse(line))
}

describe('format', () => {
	it('formats the listed extensions in a staging copy, then writes them as any other file', async () => {
		const output = path.join(directory, 'formatted')
		const log = path.join(directory, 'formatted.log')
		const result = await generate(
			{
				format: [
					fake('format', log),
				],
				input: {
					path: path.join(FIXTURES, 'cats.yaml'),
				},
				output: {
					path: output,
				},
				plugins: [
					plugin(),
				],
			},
			{
				logger: silent,
				workingDirectory: directory,
			},
		)
		const cat = await readFile(
			path.join(output, 'Sources/Api/Cat.swift'),
			'utf8',
		)

		expect(cat).toBe(`${GENERATED_HEADER}\nSTRUCT Cat {}\n`)
		// Only the extensions it lists: Kotlin and Markdown are as the plugin wrote them.
		expect(await readFile(path.join(output, 'kotlin/Cat.kt'), 'utf8')).toBe(
			`${GENERATED_HEADER}\ndata class Cat(val name: String) // struct\n`,
		)
		expect(await readFile(path.join(output, 'README.md'), 'utf8')).toBe(
			'# struct stays\n',
		)

		// It ran once, in the config's directory, on the staged files (header included), sorted.
		const [run, ...more] = await runs(log)

		expect(more).toEqual([])
		expect(run!.cwd).toBe(await realDirectory(directory))
		expect(run!.files).toEqual(
			[
				...run!.files,
			].sort(),
		)
		expect(
			run!.files.every((file) =>
				file.startsWith(path.join(output, FORMAT_DIRECTORY, 'Sources/Api/')),
			),
		).toBe(true)
		expect(run!.files).toHaveLength(5)

		// The staging copy is gone, and the manifest lists what a run without formatter lists.
		expect(await exists(path.join(output, FORMAT_DIRECTORY))).toBe(false)
		expect(
			JSON.parse(await readFile(path.join(output, MANIFEST_FILE), 'utf8'))
				.files,
		).toEqual(result.files)
		expect(result.files).not.toContain(
			expect.stringContaining(FORMAT_DIRECTORY),
		)

		// Its own phase in the timings, after every plugin and before the write.
		expect(result.timings.map((timing) => timing.phase)).toEqual([
			'parse',
			'model',
			'plugin',
			'format',
			'write',
		])
		expect(result.timings[3]!.name).toBe('fake-format')
	})

	it('writes the same bytes twice and leaves an unchanged file alone', async () => {
		const output = path.join(directory, 'twice')
		const log = path.join(directory, 'twice.log')
		const config = {
			format: [
				fake('format', log),
			],
			input: {
				path: path.join(FIXTURES, 'cats.yaml'),
			},
			output: {
				path: output,
			},
			plugins: [
				plugin(),
			],
		}

		await generate(config, {
			logger: silent,
		})

		const first = await snapshot(output)
		const modified = (await stat(path.join(output, 'Sources/Api/Cat.swift')))
			.mtimeMs

		await new Promise((resolve) => setTimeout(resolve, 20))
		await generate(config, {
			logger: silent,
		})

		expect(await snapshot(output)).toEqual(first)
		expect(
			(await stat(path.join(output, 'Sources/Api/Cat.swift'))).mtimeMs,
		).toBe(modified)
	})

	it('splits a long list of files into runs of 200', async () => {
		const output = path.join(directory, 'batches')
		const log = path.join(directory, 'batches.log')

		await generate(
			{
				format: [
					fake('format', log),
				],
				input: {
					path: path.join(FIXTURES, 'cats.yaml'),
				},
				output: {
					path: output,
				},
				plugins: [
					plugin(450),
				],
			},
			{
				logger: silent,
			},
		)

		expect((await runs(log)).map((run) => run.files.length)).toEqual([
			200,
			200,
			50,
		])
	})

	it('fails with the exit code and the first lines a failed formatter printed, and writes nothing', async () => {
		const output = path.join(directory, 'failing')
		const config = (mode: string) => ({
			format: [
				fake(mode, path.join(directory, 'failing.log')),
			],
			input: {
				path: path.join(FIXTURES, 'cats.yaml'),
			},
			output: {
				path: output,
			},
			plugins: [
				plugin(),
			],
		})

		// A first run that fails leaves no output behind at all, nor the folders made for it.
		const nested = path.join(directory, 'nested-new', 'deeper', 'output')

		await expect(
			generate(
				{
					...config('fail'),
					output: {
						path: nested,
					},
				},
				{
					logger: silent,
				},
			),
		).rejects.toThrow('The formatter fake-format failed (exit 3)')
		expect(await exists(path.join(directory, 'nested-new'))).toBe(false)

		// A folder Molda does not own is refused before any formatter runs or anything is staged.
		const foreign = path.join(directory, 'foreign')

		await mkdir(path.join(foreign, FORMAT_DIRECTORY), {
			recursive: true,
		})
		await writeFile(path.join(foreign, FORMAT_DIRECTORY, 'keep.txt'), 'mine')
		await expect(
			generate(
				{
					...config('format'),
					output: {
						path: foreign,
					},
				},
				{
					logger: silent,
				},
			),
		).rejects.toThrow('holds files Molda did not write')
		expect(
			await readFile(path.join(foreign, FORMAT_DIRECTORY, 'keep.txt'), 'utf8'),
		).toBe('mine')

		// A first run that fails leaves no output behind at all.
		await expect(
			generate(config('fail'), {
				logger: silent,
			}),
		).rejects.toThrow(
			`The formatter fake-format failed (exit 3): ${process.execPath} ${script} fail ${path.join(directory, 'failing.log')} on 5 files\n  Unexpected token at Cat.swift:1\n  second line`,
		)
		expect(await exists(output)).toBe(false)

		// After a good run, a failing one leaves every file as it was.
		await generate(config('format'), {
			logger: silent,
		})

		const before = await snapshot(output)

		await expect(
			generate(config('fail'), {
				logger: silent,
			}),
		).rejects.toThrow('The formatter fake-format failed (exit 3)')
		expect(await snapshot(output)).toEqual(before)
		expect(await exists(path.join(output, FORMAT_DIRECTORY))).toBe(false)

		await expect(
			generate(config('delete'), {
				logger: silent,
			}),
		).rejects.toThrow(
			'The formatter fake-format failed: it deleted Sources/Api/Cat.swift; a formatter must rewrite files in place',
		)
		expect(await snapshot(output)).toEqual(before)
	})

	it('names a formatter that cannot start', async () => {
		await expect(
			generate(
				{
					format: [
						ktlint({
							command: [
								path.join(directory, 'no-such-ktlint'),
								'--format',
							],
						}),
					],
					input: {
						path: path.join(FIXTURES, 'cats.yaml'),
					},
					output: {
						path: path.join(directory, 'missing'),
					},
					plugins: [
						plugin(),
					],
				},
				{
					logger: silent,
				},
			),
		).rejects.toThrow(
			`The formatter ktlint failed: ${path.join(directory, 'no-such-ktlint')} could not start`,
		)
	})

	it('ships swift-format and ktlint presets, each command replaceable', () => {
		expect(swiftFormat()).toEqual({
			command: [
				'xcrun',
				'swift-format',
				'format',
				'--in-place',
			],
			extensions: [
				'.swift',
			],
			name: 'swift-format',
		})
		expect(ktlint()).toEqual({
			accepts: expect.any(Function),
			command: [
				'ktlint',
				'--format',
			],
			extensions: [
				'.kt',
			],
			name: 'ktlint',
		})
		expect(
			swiftFormat({
				command: [
					'swift-format',
					'-i',
				],
			}).command,
		).toEqual([
			'swift-format',
			'-i',
		])
	})

	it('refuses a malformed format list before reading anything', () => {
		const base = {
			input: {
				path: 'cats.yaml',
			},
			output: {
				path: 'generated',
			},
			plugins: [],
		}

		expect(() =>
			validateConfig(
				{
					...base,
					format: [
						{
							command: 'swift-format',
							extensions: [
								'.swift',
							],
							name: 'swift-format',
						},
					],
				},
				'native-molda.config.ts',
			),
		).toThrow(
			"native-molda.config.ts: format must be a list of { name, extensions: ['.swift'], command: ['program', ...], accepts? } (swiftFormat(), ktlint(), ...)",
		)
		expect(() =>
			validateConfig(
				{
					...base,
					format: [
						{
							command: [
								'x',
							],
							extensions: [
								'swift',
							],
							name: 'x',
						},
					],
				},
				'native-molda.config.ts',
			),
		).toThrow('format must be a list')
		expect(() =>
			validateConfig(
				{
					...base,
					format: [
						{
							accepts: true,
							command: [
								'x',
							],
							extensions: [
								'.kt',
							],
							name: 'x',
						},
					],
				},
				'native-molda.config.ts',
			),
		).toThrow('format must be a list')
	})

	it('passes ktlint’s exit 1 only when every violation left is one it cannot fix', () => {
		const accepts = ktlint().accepts!
		const unfixable =
			'/out/.molda-format/Cat.kt:12:141: Exceeded max line length (140) (cannot be auto-corrected) (standard:max-line-length)'
		const summary =
			'\nSummary error count (descending) by rule:\n  standard:max-line-length: 1'

		expect(
			accepts({
				code: 1,
				output: `${unfixable}\n${unfixable}${summary}`,
			}),
		).toBe(true)
		// A file it cannot parse, a rule that crashed, a bad option, nothing reported or another code: a failure.
		expect(
			accepts({
				code: 1,
				output: `${unfixable}\n/out/.molda-format/Dog.kt:4:9: Not a valid Kotlin file (4:9 expecting ')') ()`,
			}),
		).toBe(false)
		expect(
			accepts({
				code: 1,
				output:
					"/out/.molda-format/Cat.kt:3:1: Internal Error (rule 'standard:indent') in /out/.molda-format/Cat.kt at position '3:1'. Please create a ticket at https://github.com/pinterest/ktlint/issues and provide the source code that triggered an error. (standard:indent)",
			}),
		).toBe(false)
		expect(
			accepts({
				code: 1,
				output:
					'Usage: ktlint [<options>]\n\nError: no such option --no-such-flag',
			}),
		).toBe(false)
		expect(
			accepts({
				code: 1,
				output: '',
			}),
		).toBe(false)
		expect(
			accepts({
				code: 2,
				output: unfixable,
			}),
		).toBe(false)
	})

	it('writes what ktlint formatted when only violations it cannot fix are left, and fails on a file it cannot parse', async () => {
		const output = path.join(directory, 'ktlint-unfixable')
		const config = (mode: string) => ({
			format: [
				ktlint({
					command: [
						process.execPath,
						script,
						mode,
						path.join(directory, 'ktlint-unfixable.log'),
					],
				}),
			],
			input: {
				path: path.join(FIXTURES, 'cats.yaml'),
			},
			output: {
				path: output,
			},
			plugins: [
				plugin(),
			],
		})

		await generate(config('unfixable'), {
			logger: silent,
		})
		expect(await readFile(path.join(output, 'kotlin/Cat.kt'), 'utf8')).toBe(
			`${GENERATED_HEADER}\ndata class Cat(val name: String) // STRUCT\n`,
		)

		const before = await snapshot(output)

		await expect(
			generate(config('unparsable'), {
				logger: silent,
			}),
		).rejects.toThrow('The formatter ktlint failed (exit 1): ')
		expect(await snapshot(output)).toEqual(before)
	})

	// The formatters installed on this machine: Xcode's swift-format and ktlint. The fake formatter
	// above stands for any command, and for either where it is missing.
	const hasSwiftFormat =
		process.platform === 'darwin' &&
		spawnSync('xcrun', [
			'--find',
			'swift-format',
		]).status === 0

	it.skipIf(!hasSwiftFormat)(
		'runs Xcode’s swift-format over a generated module, the same bytes on every run',
		async () => {
			const output = path.join(directory, 'swift-format')
			const config = {
				format: [
					swiftFormat(),
				],
				input: {
					path: path.join(FIXTURES, 'cats.yaml'),
				},
				output: {
					path: output,
				},
				plugins: [
					pluginSwift({
						module: 'Cats',
					}),
				],
			}
			const result = await generate(config, {
				logger: silent,
			})
			const api = await readFile(
				path.join(output, 'Cats/Client/PetApi.swift'),
				'utf8',
			)

			// swift-format's default indentation is two spaces; Molda writes four.
			expect(api.startsWith(`${GENERATED_HEADER}\n`)).toBe(true)
			expect(api).toMatch(
				/\n {2}public init\(client: HTTPClient\) \{\n {4}self\.client = client\n {2}\}/,
			)
			expect(
				result.timings.find((timing) => timing.phase === 'format'),
			).toMatchObject({
				name: 'swift-format',
			})

			const first = await snapshot(output)

			await generate(config, {
				logger: silent,
			})
			expect(await snapshot(output)).toEqual(first)
		},
	)

	const hasKtlint =
		spawnSync('ktlint', [
			'--version',
		]).status === 0

	it.skipIf(!hasKtlint)(
		'runs ktlint over a generated package, passes the lines it cannot shorten, the same bytes on every run',
		async () => {
			const output = path.join(directory, 'ktlint')
			const unformatted = path.join(directory, 'ktlint-unformatted')
			const plugins = [
				pluginKotlin({
					nativeUI: true,
					packageName: 'com.acme.console',
				}),
			]
			const input = {
				// Its options' KDoc runs past ktlint's 140 columns, which it cannot fix: an exit 1 that passes.
				path: path.join(FIXTURES, 'turystack-console.json'),
			}
			const config = {
				format: [
					ktlint(),
				],
				input,
				output: {
					path: output,
				},
				plugins,
			}
			const result = await generate(config, {
				logger: silent,
			})

			await generate(
				{
					input,
					output: {
						path: unformatted,
					},
					plugins,
				},
				{
					logger: silent,
				},
			)

			const api = 'com/acme/console/OrganizationApi.kt'

			// ktlint wraps a class's parameters one per line; Molda writes them on one.
			expect(await readFile(path.join(unformatted, api), 'utf8')).toContain(
				'public class OrganizationApi(private val httpClient: HttpClient) {',
			)
			expect(await readFile(path.join(output, api), 'utf8')).toContain(
				'public class OrganizationApi(\n    private val httpClient: HttpClient,\n) {',
			)
			expect(
				result.timings.find((timing) => timing.phase === 'format'),
			).toMatchObject({
				name: 'ktlint',
			})

			// What is left is only lines it cannot shorten: so its `--format` exited 1, and that exit passed.
			const lint = spawnSync(
				'ktlint',
				[
					'--relative',
					'**/*.kt',
				],
				{
					cwd: output,
					encoding: 'utf8',
				},
			)
			const left = lint.stdout
				.split('\n')
				.filter((line) => /:\d+:\d+: /.test(line))

			expect(lint.status).toBe(1)
			expect(left.length).toBeGreaterThan(0)
			expect(
				left.every((line) =>
					line.endsWith(
						'Exceeded max line length (140) (standard:max-line-length)',
					),
				),
			).toBe(true)

			const first = await snapshot(output)

			await generate(config, {
				logger: silent,
			})
			expect(await snapshot(output)).toEqual(first)
		},
		60_000,
	)
})

describe('timings', () => {
	it('reports each phase in the order it ran, and the whole run', async () => {
		const output = path.join(directory, 'timed')
		const result = await generate(
			{
				input: {
					path: path.join(FIXTURES, 'cats.yaml'),
				},
				output: {
					path: output,
				},
				plugins: [
					plugin(),
					{
						generate: () => [],
						name: 'second',
					},
				],
			},
			{
				logger: silent,
			},
		)

		expect(
			result.timings.map((timing) => `${timing.phase}:${timing.name}`),
		).toEqual([
			'parse:parse',
			'model:model',
			'plugin:fake',
			'plugin:second',
			'write:write',
		])

		for (const timing of result.timings) {
			expect(timing.milliseconds).toBeGreaterThanOrEqual(0)
			// To a tenth of a millisecond.
			expect(Math.round(timing.milliseconds * 10) / 10).toBe(
				timing.milliseconds,
			)
		}

		const total = result.timings.reduce(
			(sum, timing) => sum + timing.milliseconds,
			0,
		)

		expect(result.milliseconds).toBeGreaterThanOrEqual(total - 1)
	})

	it('times loading the config file when it loads one', async () => {
		const project = path.join(directory, 'with-config')
		await generate(
			{
				input: {
					path: path.join(FIXTURES, 'cats.yaml'),
				},
				output: {
					path: path.join(project, 'warm'),
				},
				plugins: [],
			},
			{
				logger: silent,
			},
		)
		await writeFile(
			path.join(project, 'native-molda.config.mjs'),
			`export default { input: { path: ${JSON.stringify(path.join(FIXTURES, 'cats.yaml'))} }, output: { path: './generated' }, plugins: [] }\n`,
		)

		const result = await generate(undefined, {
			logger: silent,
			workingDirectory: project,
		})

		expect(result.timings.map((timing) => timing.phase)).toEqual([
			'config',
			'parse',
			'model',
			'write',
		])
	})

	it('describes them on one line, as the CLI prints them', () => {
		expect(
			describeTimings({
				milliseconds: 30.25,
				timings: [
					{
						milliseconds: 4,
						name: 'parse',
						phase: 'parse',
					},
					{
						milliseconds: 12.3,
						name: 'molda/swift-types',
						phase: 'plugin',
					},
				],
			}),
		).toBe('parse 4.0 ms · molda/swift-types 12.3 ms · total 30.3 ms')
	})
})

async function realDirectory(directoryPath: string): Promise<string> {
	const { realpath } = await import('node:fs/promises')

	return realpath(directoryPath)
}
