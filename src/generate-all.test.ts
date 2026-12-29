import {
	access,
	mkdtemp,
	readdir,
	readFile,
	rm,
	writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { generateAll, staleFiles } from '@/generate-all.js'

import type { MoldaConfig } from '@/config/define-config.js'

const CATS = path.resolve(import.meta.dirname, '../fixtures/cats.yaml')

let directory: string

/** One client of an audience: the names of its schemas, and a file of its own. */
function client(audience: string, extra: Partial<MoldaConfig> = {}) {
	return {
		input: {
			path: CATS,
		},
		output: {
			path: `./clients/${audience}`,
		},
		plugins: [
			{
				generate: (document) => [
					{
						content: document.schemas.map(({ name }) => name).join('\n'),
						path: 'Names.swift',
					},
					{
						content: audience,
						path: `${audience}.swift`,
					},
				],
				name: 'names',
			},
		],
		...extra,
	} satisfies MoldaConfig
}

const options = () => ({
	workingDirectory: directory,
})

beforeEach(async () => {
	directory = await mkdtemp(path.join(tmpdir(), 'molda-all-'))
})

afterEach(async () => {
	await rm(directory, {
		force: true,
		recursive: true,
	})
})

describe('several audiences', () => {
	it('writes one client per document', async () => {
		const results = await generateAll(
			[
				client('auth'),
				client('customer'),
			],
			options(),
		)

		expect(results.map(({ output }) => path.basename(output))).toEqual([
			'auth',
			'customer',
		])
		expect(
			await readFile(
				path.join(directory, 'clients/customer/customer.swift'),
				'utf8',
			),
		).toContain('customer')
	})

	it('refuses two configs that would remove one another, and an empty list', async () => {
		await expect(
			generateAll(
				[
					client('auth'),
					client('auth', {
						output: {
							path: 'clients/other/../auth',
						},
					}),
				],
				options(),
			),
		).rejects.toThrow('two configs write under')
		await expect(generateAll([], options())).rejects.toThrow('empty')
	})
})

describe('the check', () => {
	it('names what is missing, changed or left over, and touches nothing', async () => {
		const configs = [
			client('auth'),
			client('customer'),
		]

		await generateAll(configs, options())
		expect(await staleFiles(configs, options())).toEqual([])

		await writeFile(
			path.join(directory, 'clients/auth/Names.swift'),
			'edited by hand',
		)
		await rm(path.join(directory, 'clients/customer/customer.swift'))
		// A file nobody generated is not the check's business.
		await writeFile(path.join(directory, 'clients/auth/README.md'), 'notes')

		expect(await staleFiles(configs, options())).toEqual([
			'clients/auth/Names.swift',
			'clients/customer/customer.swift',
		])
		await expect(
			access(path.join(directory, 'clients/customer/customer.swift')),
		).rejects.toThrow()
	})

	it('names a file the config no longer writes', async () => {
		await generateAll(
			[
				client('auth'),
			],
			options(),
		)

		expect(
			await staleFiles(
				[
					client('auth', {
						plugins: client('customer').plugins,
					}),
				],
				options(),
			),
		).toEqual([
			'clients/auth/.molda-manifest.json',
			'clients/auth/auth.swift',
			'clients/auth/customer.swift',
		])
	})

	it('names every file when nothing was generated, or the list of files is broken', async () => {
		const configs = [
			client('auth'),
		]

		expect(await staleFiles(configs, options())).toHaveLength(3)

		await generateAll(configs, options())
		await writeFile(
			path.join(directory, 'clients/auth/.molda-manifest.json'),
			'{',
		)
		expect(await staleFiles(configs, options())).toEqual([
			'clients/auth/.molda-manifest.json',
		])
	})

	it('formats beside the output, where the formatter finds its settings, and leaves nothing there', async () => {
		const configs = [
			client('auth', {
				format: [
					{
						command: [
							process.execPath,
							'-e',
							'0',
						],
						extensions: [
							'.swift',
						],
						name: 'nothing',
					},
				],
			}),
		]

		await generateAll(configs, options())

		expect(await staleFiles(configs, options())).toEqual([])
		expect(await readdir(path.join(directory, 'clients'))).toEqual([
			'auth',
		])
	})
})
