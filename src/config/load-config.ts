import { access } from 'node:fs/promises'
import path from 'node:path'

import { createJiti } from 'jiti'

import type { MoldaConfig } from '@/config/define-config.js'
import { validateFormatters } from '@/format/formatter.js'

export const CONFIG_FILES = [
	'native-molda.config.ts',
	'native-molda.config.mts',
	'native-molda.config.js',
	'native-molda.config.mjs',
]

type LoadedFile = {
	/** Directory of the config file: relative paths inside it resolve from here. */
	workingDirectory: string
	file: string
}

export type LoadedConfig = LoadedFile & {
	config: MoldaConfig
}

export type LoadedConfigs = LoadedFile & {
	/** In the order the file lists them; one when it exports a single config. */
	configs: MoldaConfig[]
}

async function exists(file: string): Promise<boolean> {
	try {
		await access(file)
		return true
	} catch {
		return false
	}
}

function isRecord(value: unknown): value is Record<string, unknown> {
	if (typeof value !== 'object' || value === null) {
		return false
	}

	const isArray = Array.isArray(value)

	return !isArray
}

/** Names what is wrong with a config, so `native-molda generate` fails before reading anything. */
export function validateConfig(value: unknown, source: string): MoldaConfig {
	if (!isRecord(value)) {
		throw new Error(`${source} must export default defineConfig({ ... })`)
	}

	const input = value.input
	const hasInput =
		isRecord(input) &&
		(typeof input.path === 'string' ||
			typeof input.url === 'string' ||
			isRecord(input.document))

	if (!hasInput) {
		throw new Error(
			`${source}: input must be { path }, { url } or { document }`,
		)
	}

	const output = value.output
	const hasOutput =
		isRecord(output) && typeof output.path === 'string' && output.path !== ''

	if (!hasOutput) {
		throw new Error(
			`${source}: output.path is required: the directory every plugin writes under`,
		)
	}

	const plugins = value.plugins
	const validPlugins =
		Array.isArray(plugins) &&
		plugins.every(
			(plugin) =>
				isRecord(plugin) &&
				typeof plugin.name === 'string' &&
				plugin.name !== '' &&
				typeof plugin.generate === 'function',
		)

	if (!validPlugins) {
		throw new Error(
			`${source}: plugins must be a list of { name, generate } (pluginSwift(), pluginKotlin(), ...)`,
		)
	}

	const names = (
		plugins as {
			name: string
		}[]
	).map((plugin) => plugin.name)
	const repeated = names.find((name, index) => names.indexOf(name) !== index)

	if (repeated !== undefined) {
		throw new Error(`${source}: the plugin ${repeated} is listed twice`)
	}

	if (value.format !== undefined) {
		validateFormatters(value.format, source)
	}

	return value as MoldaConfig
}

/** The same for a list of configs, which may not write over one another. */
export function validateConfigs(value: unknown, source: string): MoldaConfig[] {
	if (!Array.isArray(value)) {
		return [
			validateConfig(value, source),
		]
	}

	if (value.length === 0) {
		throw new Error(`${source}: the list of configs is empty`)
	}

	const configs = value.map((config, index) =>
		validateConfig(config, `${source}, config ${index + 1}`),
	)
	const outputs = configs.map(({ output }) => path.normalize(output.path))
	const repeated = outputs.find(
		(output, index) => outputs.indexOf(output) !== index,
	)

	if (repeated !== undefined) {
		throw new Error(
			`${source}: two configs write under ${repeated}; each one removes what the other wrote`,
		)
	}

	return configs
}

/** Loads `file`, or the first `native-molda.config.*` in `workingDirectory`; TypeScript needs no build step. */
export async function loadConfigs(
	workingDirectory: string,
	file?: string,
): Promise<LoadedConfigs> {
	let resolved: string | undefined

	if (file) {
		resolved = path.resolve(workingDirectory, file)

		const fileExists = await exists(resolved)

		if (!fileExists) {
			throw new Error(`Config file ${resolved} does not exist`)
		}
	} else {
		for (const name of CONFIG_FILES) {
			const candidateExists = await exists(path.join(workingDirectory, name))

			if (candidateExists) {
				resolved = path.join(workingDirectory, name)
				break
			}
		}
	}

	if (!resolved) {
		throw new Error(
			`No config file found in ${workingDirectory}; create ${CONFIG_FILES[0]} or pass --config`,
		)
	}

	const jiti = createJiti(import.meta.url, {
		moduleCache: false,
	})
	const loaded = await jiti.import<unknown>(resolved, {
		default: true,
	})

	return {
		configs: validateConfigs(loaded, resolved),
		file: resolved,
		workingDirectory: path.dirname(resolved),
	}
}

/** Loads the one config of a file; a file that lists several is refused. */
export async function loadConfig(
	workingDirectory: string,
	file?: string,
): Promise<LoadedConfig> {
	const { configs, ...loaded } = await loadConfigs(workingDirectory, file)
	const [config, ...others] = configs

	if (!config || others.length > 0) {
		throw new Error(
			`${loaded.file} lists ${configs.length} configs; generate them with generateAll()`,
		)
	}

	return {
		...loaded,
		config,
	}
}
