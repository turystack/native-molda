import path from 'node:path'

import type { MoldaConfig } from '@/config/define-config.js'
import { loadConfig, validateConfig } from '@/config/load-config.js'
import { formatFiles } from '@/format/formatter.js'
import { loadInput } from '@/input/load-input.js'
import { buildDocument } from '@/model/build-document.js'
import type { MoldaDocument } from '@/model/types.js'
import type { Logger, PluginContext } from '@/plugin/types.js'
import {
	checkOutput,
	type PluginFile,
	writeOutput,
} from '@/plugin/write-output.js'

export type GenerateOptions = {
	/** Relative `input` and `output` paths resolve against it. Defaults to `process.cwd()`; a loaded config file uses its own directory. */
	workingDirectory?: string
	/** Without a config: the file to load instead of the first `native-molda.config.*` found. */
	configFile?: string
	logger?: Logger
}

/**
 * What a run spent its time on: `config` (only when the config file is
 * loaded), `parse` (the document read and its references bundled), `model`,
 * one `plugin` per plugin, one `format` per formatter, then `write`.
 */
export type GenerationPhase =
	| 'config'
	| 'parse'
	| 'model'
	| 'plugin'
	| 'format'
	| 'write'

export type GenerationTiming = {
	phase: GenerationPhase
	/** The phase, or the plugin or formatter it ran: `molda/swift-types`, `swift-format`. */
	name: string
	/** To a tenth of a millisecond. */
	milliseconds: number
}

export type GenerateResult = {
	document: MoldaDocument
	/** The absolute output root. */
	output: string
	/** What this run wrote, relative to `output`, sorted. */
	files: string[]
	/** Each phase in the order it ran. */
	timings: GenerationTiming[]
	/** The whole run, to a tenth of a millisecond. */
	milliseconds: number
}

const consoleLogger: Logger = {
	info: (message) => console.log(message),
	warn: (message) => console.warn(message),
}

function isGeneratedFile(value: unknown): value is PluginFile {
	return (
		typeof value === 'object' &&
		value !== null &&
		'path' in value &&
		typeof value.path === 'string' &&
		'content' in value &&
		typeof value.content === 'string'
	)
}

export function tenths(milliseconds: number): number {
	return Math.round(milliseconds * 10) / 10
}

/** `config 210.4 ms · parse 9.1 ms · … · total 301.9 ms`: what `native-molda generate` prints. */
export function describeTimings(
	result: Pick<GenerateResult, 'milliseconds' | 'timings'>,
): string {
	return [
		...result.timings.map(
			(timing) => `${timing.name} ${timing.milliseconds.toFixed(1)} ms`,
		),
		`total ${result.milliseconds.toFixed(1)} ms`,
	].join(' · ')
}

/**
 * Loads the config (when none is given) and the document, builds the model,
 * runs every plugin and every formatter, then writes their files under the
 * output. Nothing is written until every plugin and formatter has returned.
 */
export async function generate(
	config?: MoldaConfig,
	options: GenerateOptions = {},
): Promise<GenerateResult> {
	const started = performance.now()
	const timings: GenerationTiming[] = []

	async function timed<Value>(
		phase: GenerationPhase,
		name: string,
		work: () => Promise<Value> | Value,
	): Promise<Value> {
		const phaseStarted = performance.now()
		const value = await work()

		timings.push({
			milliseconds: tenths(performance.now() - phaseStarted),
			name,
			phase,
		})

		return value
	}

	let resolvedConfig: MoldaConfig
	let workingDirectory = path.resolve(options.workingDirectory ?? process.cwd())

	if (config) {
		resolvedConfig = validateConfig(config, 'The config')
	} else {
		const loaded = await timed('config', 'config', () =>
			loadConfig(workingDirectory, options.configFile),
		)

		resolvedConfig = loaded.config
		workingDirectory = loaded.workingDirectory
	}

	const logger = options.logger ?? consoleLogger
	const input = await timed('parse', 'parse', () =>
		loadInput(resolvedConfig.input, {
			workingDirectory,
		}),
	)
	const document = await timed('model', 'model', () =>
		buildDocument(input.document, {
			...(resolvedConfig.filter
				? {
						filter: resolvedConfig.filter,
					}
				: {}),
			warn: (message) => logger.warn(message),
		}),
	)
	const output = path.resolve(workingDirectory, resolvedConfig.output.path)
	const context: PluginContext = {
		logger,
		output,
	}
	const files: PluginFile[] = []

	for (const plugin of resolvedConfig.plugins) {
		const returned = await timed('plugin', plugin.name, async () => {
			try {
				return (await plugin.generate(document, context)) as unknown
			} catch (error) {
				throw new Error(
					`The plugin ${plugin.name} failed: ${error instanceof Error ? error.message : String(error)}`,
				)
			}
		})
		const valid = Array.isArray(returned) && returned.every(isGeneratedFile)

		if (!valid) {
			throw new Error(
				`The plugin ${plugin.name} must return a list of { path, content }`,
			)
		}

		for (const file of returned as PluginFile[]) {
			files.push({
				content: file.content,
				path: file.path,
				plugin: plugin.name,
			})
		}
	}

	const formatters = resolvedConfig.format ?? []
	const clean = resolvedConfig.output.clean ?? true

	// What the writer would refuse is refused before a formatter touches the output.
	if (formatters.length > 0) {
		await checkOutput(output, files, {
			clean,
		})
	}

	const formatted = await formatFiles(files, formatters, {
		onTiming: (timing) =>
			timings.push({
				milliseconds: tenths(timing.milliseconds),
				name: timing.name,
				phase: 'format',
			}),
		output,
		workingDirectory,
	})
	const written = await timed('write', 'write', () =>
		writeOutput(output, formatted, {
			clean,
		}),
	)

	return {
		document,
		files: written,
		milliseconds: tenths(performance.now() - started),
		output,
		timings,
	}
}
