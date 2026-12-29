import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { defineConfig } from '@/config/define-config.js'
import { loadConfig, loadConfigs } from '@/config/load-config.js'

let directory: string

beforeAll(async () => {
	directory = await mkdtemp(path.join(tmpdir(), 'molda-config-'))
})

afterAll(async () => {
	await rm(directory, {
		force: true,
		recursive: true,
	})
})

const VALID = `{ input: { path: './openapi.yaml' }, output: { path: './generated', clean: true }, plugins: [{ name: 'fake', generate: () => [] }] }`

describe('defineConfig', () => {
	it('returns the config it is given', () => {
		const config = {
			input: {
				path: 'openapi.yaml',
			},
			output: {
				path: 'generated',
			},
			plugins: [],
		}

		expect(defineConfig(config)).toBe(config)
	})
})

describe('loadConfig', () => {
	it('finds native-molda.config.ts and loads TypeScript without a build', async () => {
		const project = path.join(directory, 'typescript')

		await mkdir(project)
		await writeFile(
			path.join(project, 'native-molda.config.ts'),
			`const output: { path: string; clean: boolean } = { path: './generated', clean: true }\nexport default { input: { path: './openapi.yaml' }, output, plugins: [] as { name: string; generate: () => [] }[] }\n`,
		)

		const loaded = await loadConfig(project)

		expect(loaded.config).toEqual({
			input: {
				path: './openapi.yaml',
			},
			output: {
				clean: true,
				path: './generated',
			},
			plugins: [],
		})
		expect(loaded.file).toBe(path.join(project, 'native-molda.config.ts'))
		expect(loaded.workingDirectory).toBe(project)
	})

	it('prefers native-molda.config.ts over the other names, and finds .mts, .js and .mjs', async () => {
		for (const name of [
			'native-molda.config.mts',
			'native-molda.config.js',
			'native-molda.config.mjs',
		]) {
			const project = path.join(directory, name.replaceAll('.', '-'))

			await mkdir(project)
			await writeFile(path.join(project, name), `export default ${VALID}\n`)

			const loaded = await loadConfig(project)

			expect(loaded.file).toBe(path.join(project, name))
			expect(loaded.config.plugins[0]?.name).toBe('fake')
		}

		const both = path.join(directory, 'both')

		await mkdir(both)
		await writeFile(
			path.join(both, 'native-molda.config.mjs'),
			`export default ${VALID}\n`,
		)
		await writeFile(
			path.join(both, 'native-molda.config.ts'),
			`export default ${VALID}\n`,
		)

		expect((await loadConfig(both)).file).toBe(
			path.join(both, 'native-molda.config.ts'),
		)
	})

	it('loads an explicit file, resolving the working directory to its directory', async () => {
		await mkdir(path.join(directory, 'nested'))
		await writeFile(
			path.join(directory, 'nested/custom.mjs'),
			`export default ${VALID}\n`,
		)

		const loaded = await loadConfig(directory, 'nested/custom.mjs')

		expect(loaded.workingDirectory).toBe(path.join(directory, 'nested'))
	})

	it('explains a missing or malformed config', async () => {
		const empty = path.join(directory, 'empty')

		await mkdir(empty)

		const cases: [
			string,
			string,
			string,
		][] = [
			[
				'not-object.mjs',
				'export default 42\n',
				'must export default defineConfig({ ... })',
			],
			[
				'no-input.mjs',
				`export default { output: { path: 'x' }, plugins: [] }\n`,
				'input must be { path }, { url } or { document }',
			],
			[
				'no-output.mjs',
				`export default { input: { path: 'x' }, plugins: [] }\n`,
				'output.path is required',
			],
			[
				'bad-plugin.mjs',
				`export default { input: { path: 'x' }, output: { path: 'y' }, plugins: [{ name: 'a' }] }\n`,
				'plugins must be a list of { name, generate }',
			],
			[
				'twice.mjs',
				`export default { input: { path: 'x' }, output: { path: 'y' }, plugins: [{ name: 'a', generate: () => [] }, { name: 'a', generate: () => [] }] }\n`,
				'the plugin a is listed twice',
			],
		]

		for (const [file, content, message] of cases) {
			await writeFile(path.join(directory, file), content)
			await expect(loadConfig(directory, file)).rejects.toThrow(message)
		}

		await expect(loadConfig(empty)).rejects.toThrow('No config file found')
		await expect(loadConfig(directory, 'nope.ts')).rejects.toThrow(
			'does not exist',
		)
	})

	it('loads a list of configs, which only the caller for several takes', async () => {
		await writeFile(
			path.join(directory, 'several.mjs'),
			`export default [${VALID}, ${VALID.replace('./generated', './other')}]\n`,
		)

		const { configs } = await loadConfigs(directory, 'several.mjs')

		expect(configs.map(({ output }) => output.path)).toEqual([
			'./generated',
			'./other',
		])
		await expect(loadConfig(directory, 'several.mjs')).rejects.toThrow(
			'lists 2 configs; generate them with generateAll()',
		)
	})
})
