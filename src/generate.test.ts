import {
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	rm,
	stat,
	symlink,
	writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { generate } from '@/generate.js'

import type { MoldaConfig } from '@/config/define-config.js'
import { MoldaModelError } from '@/model/errors.js'
import type { MoldaDocument } from '@/model/types.js'
import type { Logger, Plugin } from '@/plugin/types.js'
import {
	finalContent,
	GENERATED_HEADER,
	MANIFEST_FILE,
} from '@/plugin/write-output.js'

const FIXTURES = path.resolve(import.meta.dirname, '../fixtures')

const silent: Logger = {
	info: () => undefined,
	warn: () => undefined,
}

let directory: string

beforeAll(async () => {
	directory = await mkdtemp(path.join(tmpdir(), 'molda-generate-'))
})

afterAll(async () => {
	await rm(directory, {
		force: true,
		recursive: true,
	})
})

/** One Swift file per schema, plus a README, so a test can see what a run wrote. */
function fakePlugin(name = 'fake'): Plugin {
	return {
		generate(document: MoldaDocument) {
			return [
				...document.schemas.map((schema) => ({
					content: `struct ${schema.name} {}`,
					path: `Sources/Api/${schema.name}.swift`,
				})),
				{
					content: `# ${document.title}\r\n`,
					path: 'README.md',
				},
			]
		},
		name,
	}
}

function configFor(
	output: string,
	overrides: Partial<MoldaConfig> = {},
): MoldaConfig {
	return {
		input: {
			path: path.join(FIXTURES, 'cats.yaml'),
		},
		output: {
			path: output,
		},
		plugins: [
			fakePlugin(),
		],
		...overrides,
	}
}

async function listFiles(root: string): Promise<string[]> {
	const entries = await readdir(root, {
		recursive: true,
		withFileTypes: true,
	})

	return entries
		.filter((entry) => entry.isFile())
		.map((entry) =>
			path.relative(root, path.join(entry.parentPath, entry.name)),
		)
		.sort()
}

describe('finalContent', () => {
	it('adds the header to Swift and Kotlin only, once, with \\n endings and one trailing newline', () => {
		expect(
			finalContent({
				content: 'struct A {}',
				path: 'A.swift',
			}),
		).toBe(`${GENERATED_HEADER}\nstruct A {}\n`)
		expect(
			finalContent({
				content: 'class A\r\n',
				path: 'A.kt',
			}),
		).toBe(`${GENERATED_HEADER}\nclass A\n`)
		expect(
			finalContent({
				content: `${GENERATED_HEADER}\nclass A\n`,
				path: 'A.kt',
			}),
		).toBe(`${GENERATED_HEADER}\nclass A\n`)
		expect(
			finalContent({
				content: '{}',
				path: 'Package.json',
			}),
		).toBe('{}\n')
	})
})

describe('generate', () => {
	it('writes the plugin files, the header and the manifest', async () => {
		const output = path.join(directory, 'first')
		const result = await generate(configFor(output), {
			logger: silent,
		})

		expect(result.output).toBe(output)
		expect(result.document.schemas).toHaveLength(5)
		expect(result.files).toEqual([
			'README.md',
			'Sources/Api/Cat.swift',
			'Sources/Api/Dog.swift',
			'Sources/Api/DogBreed.swift',
			'Sources/Api/Pet.swift',
			'Sources/Api/ProblemDetails.swift',
		])
		expect(await listFiles(output)).toEqual([
			MANIFEST_FILE,
			...result.files,
		])
		expect(
			await readFile(path.join(output, 'Sources/Api/Cat.swift'), 'utf8'),
		).toBe(`${GENERATED_HEADER}\nstruct Cat {}\n`)
		expect(await readFile(path.join(output, 'README.md'), 'utf8')).toBe(
			'# Cats\n',
		)
		expect(
			JSON.parse(await readFile(path.join(output, MANIFEST_FILE), 'utf8')),
		).toEqual({
			files: result.files,
			generator: 'molda',
		})
	})

	it('writes the same bytes twice and leaves unchanged files alone', async () => {
		const output = path.join(directory, 'twice')

		await generate(configFor(output), {
			logger: silent,
		})

		const catFile = path.join(output, 'Sources/Api/Cat.swift')
		const before = await stat(catFile)
		const firstManifest = await readFile(
			path.join(output, MANIFEST_FILE),
			'utf8',
		)

		await generate(configFor(output), {
			logger: silent,
		})

		expect((await stat(catFile)).mtimeMs).toBe(before.mtimeMs)
		expect(await readFile(path.join(output, MANIFEST_FILE), 'utf8')).toBe(
			firstManifest,
		)
	})

	it('cleans the files the previous run wrote and no longer writes, keeping foreign files', async () => {
		const output = path.join(directory, 'clean')

		await generate(configFor(output), {
			logger: silent,
		})
		await writeFile(path.join(output, 'Sources/Api/Handwritten.swift'), 'x')

		await generate(
			configFor(output, {
				filter: {
					exclude: {
						operationIds: [
							'createPet',
						],
					},
					include: {
						operationIds: [
							'createPet',
						],
					},
				},
			}),
			{
				logger: silent,
			},
		)

		expect(await listFiles(output)).toEqual([
			MANIFEST_FILE,
			'README.md',
			'Sources/Api/Handwritten.swift',
		])
	})

	it('removes directories it emptied', async () => {
		const output = path.join(directory, 'empty-directories')
		const nested: Plugin = {
			generate: () => [
				{
					content: 'a',
					path: 'deep/inside/A.kt',
				},
			],
			name: 'nested',
		}

		await generate(
			configFor(output, {
				plugins: [
					nested,
				],
			}),
			{
				logger: silent,
			},
		)
		await generate(
			configFor(output, {
				plugins: [],
			}),
			{
				logger: silent,
			},
		)

		expect(await readdir(output)).toEqual([
			MANIFEST_FILE,
		])
	})

	it('keeps the previous files in the manifest when clean is false', async () => {
		const output = path.join(directory, 'no-clean')
		const only = (file: string): Plugin => ({
			generate: () => [
				{
					content: file,
					path: file,
				},
			],
			name: 'only',
		})

		await generate(
			configFor(output, {
				plugins: [
					only('A.kt'),
				],
			}),
			{
				logger: silent,
			},
		)
		await generate(
			configFor(output, {
				output: {
					clean: false,
					path: output,
				},
				plugins: [
					only('B.kt'),
				],
			}),
			{
				logger: silent,
			},
		)

		expect(await listFiles(output)).toEqual([
			MANIFEST_FILE,
			'A.kt',
			'B.kt',
		])
		expect(
			JSON.parse(await readFile(path.join(output, MANIFEST_FILE), 'utf8'))
				.files,
		).toEqual([
			'A.kt',
			'B.kt',
		])
	})

	it('refuses to clean a non-empty folder without a manifest, and writes into an empty one', async () => {
		const foreign = path.join(directory, 'foreign')
		const empty = path.join(directory, 'empty')

		await mkdir(foreign)
		await writeFile(path.join(foreign, 'keep.txt'), 'mine')
		await mkdir(empty)

		await expect(
			generate(configFor(foreign), {
				logger: silent,
			}),
		).rejects.toThrow(
			`holds files Molda did not write (it has no ${MANIFEST_FILE})`,
		)
		expect(await readdir(foreign)).toEqual([
			'keep.txt',
		])

		await generate(configFor(empty), {
			logger: silent,
		})
		expect(await readdir(empty)).toContain(MANIFEST_FILE)

		await generate(
			configFor(foreign, {
				output: {
					clean: false,
					path: foreign,
				},
			}),
			{
				logger: silent,
			},
		)
		expect(await readFile(path.join(foreign, 'keep.txt'), 'utf8')).toBe('mine')
	})

	it('never deletes a manifest entry that leaves the output', async () => {
		const output = path.join(directory, 'tampered')
		const outside = path.join(directory, 'outside.txt')

		await mkdir(output)
		await writeFile(outside, 'precious')
		await writeFile(
			path.join(output, MANIFEST_FILE),
			JSON.stringify({
				files: [
					'../outside.txt',
					'/etc/hosts',
				],
				generator: 'molda',
			}),
		)

		await generate(configFor(output), {
			logger: silent,
		})

		expect(await readFile(outside, 'utf8')).toBe('precious')
	})

	it('refuses a path outside the output, two plugins on one path, and a malformed return', async () => {
		const output = path.join(directory, 'refusals')
		const returning = (name: string, files: unknown): Plugin => ({
			generate: () => files as [],
			name,
		})

		await expect(
			generate(
				configFor(output, {
					plugins: [
						returning('escape', [
							{
								content: '',
								path: '../escape.swift',
							},
						]),
					],
				}),
				{
					logger: silent,
				},
			),
		).rejects.toThrow(
			'The plugin escape returned the path "../escape.swift"; a generated file needs a relative path inside the output',
		)
		await expect(
			generate(
				configFor(output, {
					plugins: [
						fakePlugin('first'),
						fakePlugin('second'),
					],
				}),
				{
					logger: silent,
				},
			),
		).rejects.toThrow(
			'The plugins first and second both write Sources/Api/Cat.swift; give each its own output',
		)
		await expect(
			generate(
				configFor(output, {
					plugins: [
						returning('wrong', [
							{
								path: 'A.kt',
							},
						]),
					],
				}),
				{
					logger: silent,
				},
			),
		).rejects.toThrow(
			'The plugin wrong must return a list of { path, content }',
		)
		await expect(
			generate(
				configFor(output, {
					plugins: [
						{
							generate: () => {
								throw new Error('no Swift today')
							},
							name: 'broken',
						},
					],
				}),
				{
					logger: silent,
				},
			),
		).rejects.toThrow('The plugin broken failed: no Swift today')
		await expect(readdir(output)).rejects.toThrow()
	})

	it('hands the plugin the output root and the logger, and reports model errors as MoldaModelError', async () => {
		const output = path.join(directory, 'context')
		const messages: string[] = []
		let seenOutput = ''

		await generate(
			configFor(output, {
				plugins: [
					{
						generate(_document, context) {
							seenOutput = context.output
							context.logger.info('hello')
							return []
						},
						name: 'context',
					},
				],
			}),
			{
				logger: {
					info: (message) => messages.push(message),
					warn: (message) => messages.push(message),
				},
			},
		)

		expect(seenOutput).toBe(output)
		expect(messages).toEqual([
			'hello',
		])

		await expect(
			generate(
				configFor(output, {
					input: {
						document: {
							info: {
								title: 'Broken',
								version: '1',
							},
							openapi: '3.1.0',
							paths: {
								'/a': {
									get: {
										operationId: 'same',
										responses: {},
									},
								},
								'/b': {
									get: {
										operationId: 'same',
										responses: {},
									},
								},
							},
						},
					},
				}),
				{
					logger: silent,
				},
			),
		).rejects.toBeInstanceOf(MoldaModelError)
	})

	it('tells a build warning through the logger, and still writes', async () => {
		const output = path.join(directory, 'warning')
		const warnings: string[] = []

		const result = await generate(
			configFor(output, {
				input: {
					document: {
						info: {
							title: 'Events',
							version: '1',
						},
						openapi: '3.1.0',
						paths: {
							'/events': {
								get: {
									operationId: 'listEvents',
									responses: {
										'200': {
											content: {
												'application/json': {
													schema: {
														discriminator: {
															propertyName: 'type',
														},
														oneOf: [
															{
																properties: {
																	type: {
																		type: 'string',
																	},
																},
																type: 'object',
															},
														],
													},
												},
											},
											description: 'OK',
										},
									},
								},
							},
						},
					},
				},
			}),
			{
				logger: {
					info: () => undefined,
					warn: (message) => warnings.push(message),
				},
			},
		)

		expect(warnings).toEqual([
			expect.stringContaining(
				'the inline variant ListEventsResponseVariant1 declares no const or enum for the discriminator "type"',
			),
		])
		expect(result.files).toContain(
			'Sources/Api/ListEventsResponseVariant1.swift',
		)
	})

	it('loads native-molda.config.* from the working directory when no config is given', async () => {
		const project = path.join(directory, 'project')

		await mkdir(project)
		await writeFile(
			path.join(project, 'native-molda.config.mjs'),
			`export default {
	input: { path: ${JSON.stringify(path.join(FIXTURES, 'petstore.yaml'))} },
	output: { path: './generated' },
	plugins: [{ name: 'list', generate: (document) => [{ path: 'operations.txt', content: document.operations.map((operation) => operation.id).join('\\n') }] }],
}
`,
		)

		const result = await generate(undefined, {
			logger: silent,
			workingDirectory: project,
		})

		expect(result.output).toBe(path.join(project, 'generated'))
		expect(
			(await readFile(path.join(project, 'generated/operations.txt'), 'utf8'))
				.trim()
				.split('\n'),
		).toHaveLength(19)
	})

	it('never follows a symlink out of the output, to clean or to write', async () => {
		const output = path.join(directory, 'symlinks')
		const victim = path.join(directory, 'victim')
		const one = (file: string): Plugin => ({
			generate: () => [
				{
					content: 'x',
					path: file,
				},
			],
			name: 'one',
		})

		await mkdir(victim)
		await writeFile(path.join(victim, 'precious.txt'), 'precious')
		await generate(
			configFor(output, {
				plugins: [
					one('link/precious.txt'),
				],
			}),
			{
				logger: silent,
			},
		)
		await rm(path.join(output, 'link'), {
			recursive: true,
		})
		await symlink(victim, path.join(output, 'link'))

		await expect(
			generate(
				configFor(output, {
					plugins: [],
				}),
				{
					logger: silent,
				},
			),
		).rejects.toThrow('is a symlink')
		await expect(
			generate(
				configFor(output, {
					plugins: [
						one('link/Evil.swift'),
					],
				}),
				{
					logger: silent,
				},
			),
		).rejects.toThrow('is a symlink')
		expect(await readdir(victim)).toEqual([
			'precious.txt',
		])
		expect(await readFile(path.join(victim, 'precious.txt'), 'utf8')).toBe(
			'precious',
		)
	})

	it('refuses to overwrite a file it did not write, and a manifest from another tool', async () => {
		const output = path.join(directory, 'adoption')
		const other = path.join(directory, 'other-tool')
		const packageFile: Plugin = {
			generate: () => [
				{
					content: '// swift-tools-version: 5.9',
					path: 'Package.swift',
				},
			],
			name: 'package',
		}

		await mkdir(output)
		await writeFile(
			path.join(output, MANIFEST_FILE),
			JSON.stringify({
				files: [],
				generator: 'molda',
			}),
		)
		await writeFile(path.join(output, 'Package.swift'), 'handwritten')

		await expect(
			generate(
				configFor(output, {
					plugins: [
						packageFile,
					],
				}),
				{
					logger: silent,
				},
			),
		).rejects.toThrow('exists and Molda did not write it')
		expect(await readFile(path.join(output, 'Package.swift'), 'utf8')).toBe(
			'handwritten',
		)

		await mkdir(other)
		await writeFile(path.join(other, 'README.md'), 'theirs')
		await writeFile(
			path.join(other, MANIFEST_FILE),
			JSON.stringify({
				files: [
					'README.md',
				],
				generator: 'other-tool',
			}),
		)

		await expect(
			generate(
				configFor(other, {
					plugins: [],
				}),
				{
					logger: silent,
				},
			),
		).rejects.toThrow('was written by "other-tool", not Molda')
		expect(await readFile(path.join(other, 'README.md'), 'utf8')).toBe('theirs')
	})

	it('refuses two paths that differ only by case', async () => {
		await expect(
			generate(
				configFor(path.join(directory, 'case'), {
					plugins: [
						{
							generate: () => [
								{
									content: 'a',
									path: 'Pet.swift',
								},
								{
									content: 'b',
									path: 'pet.swift',
								},
							],
							name: 'case',
						},
					],
				}),
				{
					logger: silent,
				},
			),
		).rejects.toThrow(
			'The plugin case writes Pet.swift and pet.swift (one file where case is ignored)',
		)
	})
})
