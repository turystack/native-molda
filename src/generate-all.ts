import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import {
	type GenerateOptions,
	type GenerateResult,
	generate,
	tenths,
} from '@/generate.js'

import type { MoldaConfig } from '@/config/define-config.js'
import { loadConfigs, validateConfigs } from '@/config/load-config.js'
import { MANIFEST_FILE, type Manifest } from '@/plugin/write-output.js'

async function resolved(
	configs: MoldaConfig[] | undefined,
	options: GenerateOptions,
): Promise<{
	configs: MoldaConfig[]
	workingDirectory: string
}> {
	const workingDirectory = path.resolve(
		options.workingDirectory ?? process.cwd(),
	)

	return configs
		? {
				configs: validateConfigs(configs, 'The config'),
				workingDirectory,
			}
		: loadConfigs(workingDirectory, options.configFile)
}

/**
 * Generates every config of a project, one after the other: an app that
 * talks to several audiences has one document, and one client, for each.
 * Without `configs`, the ones the config file exports.
 */
export async function generateAll(
	configs?: MoldaConfig[],
	options: GenerateOptions = {},
): Promise<GenerateResult[]> {
	const started = performance.now()
	const project = await resolved(configs, options)
	const loading = tenths(performance.now() - started)
	const results: GenerateResult[] = []

	for (const config of project.configs) {
		results.push(
			await generate(config, {
				...options,
				workingDirectory: project.workingDirectory,
			}),
		)
	}

	const [first] = results

	// The file is loaded once: the first run answers for it.
	if (first && !configs) {
		first.timings.unshift({
			milliseconds: loading,
			name: 'config',
			phase: 'config',
		})
		first.milliseconds = tenths(first.milliseconds + loading)
	}

	return results
}

async function read(file: string): Promise<string | undefined> {
	return readFile(file, 'utf8').catch(() => undefined)
}

/** The files a folder's manifest lists: what the run before wrote there. */
async function listed(folder: string): Promise<string[]> {
	const manifest = await read(path.join(folder, MANIFEST_FILE))

	try {
		return (JSON.parse(manifest ?? '{}') as Partial<Manifest>).files ?? []
	} catch {
		// Not a manifest any more: the comparison of its text reports it.
		return []
	}
}

async function staleOf(
	config: MoldaConfig,
	workingDirectory: string,
	options: GenerateOptions,
): Promise<string[]> {
	const output = path.resolve(workingDirectory, config.output.path)
	// A formatter looks its own settings up from the folder it runs in.
	const beside = path.dirname(output)
	const base = config.format?.length && existsSync(beside) ? beside : tmpdir()
	const expected = await mkdtemp(path.join(base, '.molda-check-'))

	try {
		const { files } = await generate(
			{
				...config,
				output: {
					path: expected,
				},
			},
			{
				...options,
				workingDirectory,
			},
		)
		const paths = new Set([
			...files,
			...(await listed(output)),
			MANIFEST_FILE,
		])
		const stale: string[] = []

		for (const file of paths) {
			const current = await read(path.join(output, file))
			const next = await read(path.join(expected, file))

			if (current !== next) {
				stale.push(path.relative(workingDirectory, path.join(output, file)))
			}
		}

		return stale
	} finally {
		await rm(expected, {
			force: true,
			recursive: true,
		})
	}
}

/**
 * The files `generateAll` would write, change or remove, relative to the
 * working directory, sorted; none when everything is up to date. It
 * generates apart and compares, so the output is never touched.
 */
export async function staleFiles(
	configs?: MoldaConfig[],
	options: GenerateOptions = {},
): Promise<string[]> {
	const project = await resolved(configs, options)
	const stale: string[] = []

	for (const config of project.configs) {
		stale.push(...(await staleOf(config, project.workingDirectory, options)))
	}

	return stale.sort()
}
