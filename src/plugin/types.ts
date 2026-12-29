import type { MoldaDocument } from '@/model/types.js'

/** One file a plugin produces; the runner writes it, adds the header and records it in the manifest. */
export type GeneratedFile = {
	/** Relative to the output root, with `/` separators: `ios/Sources/CustomerApi/Pet.swift`. */
	path: string
	content: string
}

export type Logger = {
	info(message: string): void
	warn(message: string): void
}

export type PluginContext = {
	/** The absolute output root every `GeneratedFile.path` is relative to. */
	output: string
	logger: Logger
}

/**
 * Turns the neutral model into files. A plugin never writes to disk: it
 * returns files, so the runner can refuse a collision, keep the manifest and
 * clean only what Molda wrote.
 */
export type Plugin = {
	/** Unique in a config: `molda/swift-types`. Errors and logs name the plugin by it. */
	name: string
	generate(
		document: MoldaDocument,
		context: PluginContext,
	): Promise<GeneratedFile[]> | GeneratedFile[]
}

/** Identity: lets a plugin factory be typed without importing the types. */
export function definePlugin(plugin: Plugin): Plugin {
	return plugin
}
