import type { Formatter } from '@/format/formatter.js'
import type { InputSource } from '@/input/load-input.js'
import type { Filter } from '@/model/filter.js'
import type { Plugin } from '@/plugin/types.js'

export type OutputConfig = {
	/** The root every plugin writes under; relative to the config file's directory. */
	path: string
	/**
	 * Deletes the files the previous run wrote (listed in `.molda-manifest.json`)
	 * before writing. Defaults to true. Never touches a file Molda did not write.
	 */
	clean?: boolean
}

export type MoldaConfig = {
	input: InputSource
	output: OutputConfig
	/** Picks the operations to generate; schemas they do not reach are dropped. */
	filter?: Filter
	/** Run in order; two plugins writing one path is an error. */
	plugins: Plugin[]
	/**
	 * Commands run over the generated sources before they are written, in
	 * order (`swiftFormat()`, `ktlint()`); none by default. One that fails
	 * fails the run, and nothing is written.
	 */
	format?: Formatter[]
}

/**
 * Identity: gives `native-molda.config.ts` its types. A list generates one
 * client per document: an app that talks to several audiences.
 */
export function defineConfig(config: MoldaConfig): MoldaConfig
export function defineConfig(config: MoldaConfig[]): MoldaConfig[]
export function defineConfig(
	config: MoldaConfig | MoldaConfig[],
): MoldaConfig | MoldaConfig[] {
	return config
}
