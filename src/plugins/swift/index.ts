// `molda/swift`: the Swift generator. `pluginSwift` runs the four plugins
// (types, validation, client and, unless `query: false`, the server-state
// helpers) as one; each can also be listed alone.

import { SwiftContext } from './context.js'
import { generateClient } from './generate-client.js'
import { generateNativeI18n } from './generate-native-i18n.js'
import { generateNativeUI } from './generate-native-ui.js'
import { generateQuery } from './generate-query.js'
import { generateTypes } from './generate-types.js'
import { generateValidation } from './generate-validation.js'
import {
	type PluginSwiftClientOptions,
	type PluginSwiftOptions,
	resolveSwiftOptions,
} from './options.js'

import { definePlugin, type Plugin } from '@/plugin/types.js'

export type { PluginSwiftClientOptions, PluginSwiftOptions } from './options.js'

/**
 * One file per named schema under `<output>/<module>/Types/`: structs with
 * explicit coding keys, open enums, unions with an `unknown` case, aliases.
 */
export function pluginSwiftTypes(options: PluginSwiftOptions): Plugin {
	const name = 'molda/swift-types'
	const { directory, facade, module } = resolveSwiftOptions(options, name)

	return definePlugin({
		generate(document) {
			return generateTypes(
				new SwiftContext(document, module, facade),
				directory,
			)
		},
		name,
	})
}

/**
 * The `Validatable` conformances under `<output>/<module>/Validation/`: the
 * document's constraints as `ValidationContext` rule calls.
 */
export function pluginSwiftValidation(options: PluginSwiftOptions): Plugin {
	const name = 'molda/swift-validation'
	const { directory, facade, module } = resolveSwiftOptions(options, name)

	return definePlugin({
		generate(document) {
			return generateValidation(
				new SwiftContext(document, module, facade),
				directory,
			)
		},
		name,
	})
}

/**
 * The client under `<output>/<module>/Client/`: `public struct <facade>` with
 * one property per tag, each a `<Tag>Api` whose methods are the operations.
 */
export function pluginSwiftClient(options: PluginSwiftClientOptions): Plugin {
	const name = 'molda/swift-client'
	const { directory, facade, module } = resolveSwiftOptions(options, name)

	return definePlugin({
		generate(document, context) {
			return generateClient(
				new SwiftContext(document, module, facade),
				directory,
				{
					logger: context.logger,
					validation: options.validation ?? false,
				},
			)
		},
		name,
	})
}

/**
 * The server-state helpers under `<output>/<module>/Query/`: an extension of
 * each `<Tag>Api` with `<operation>Query(…)` (a `QueryRequest`) per GET,
 * `<operation>InfiniteQuery(…)` (an `InfiniteQueryRequest`) per paginated
 * GET and `<operation>Mutation(…)` (a `MutationRequest` that invalidates the
 * tag) per write. The module needs `MoldaQuery` beside `MoldaRuntime`; the
 * app owns the `QueryClient`.
 */
export function pluginSwiftQuery(options: PluginSwiftOptions): Plugin {
	const name = 'molda/swift-query'
	const { directory, facade, module } = resolveSwiftOptions(options, name)

	return definePlugin({
		generate(document, context) {
			return generateQuery(
				new SwiftContext(document, module, facade),
				directory,
				context.logger,
			)
		},
		name,
	})
}

/**
 * The native-ui options under `<output>/<module>/Options/`: each named enum
 * conforms to `EnumOptions`, so `OrderStatus.options` lists its known values
 * as `EnumOption`s (`id`, `labelKey`, `value`), what native-ui's Select,
 * SegmentedControl and ChipGroup options are made from. Off unless listed, or
 * `nativeUI: true` on `pluginSwift`; native-ui itself is never imported.
 */
export function pluginSwiftNativeUI(options: PluginSwiftOptions): Plugin {
	const name = 'molda/swift-native-ui'
	const { directory, facade, module } = resolveSwiftOptions(options, name)

	return definePlugin({
		generate(document) {
			return generateNativeUI(
				new SwiftContext(document, module, facade),
				directory,
			)
		},
		name,
	})
}

/**
 * The words through native-i18n under `<output>/<module>/Words/`: `label`
 * on every generated enum's values and options and `message` on a
 * `ValidationIssue`, read from native-i18n's `TuryWords` (the app's
 * registered words, then native-i18n's own). The module then depends on the
 * `NativeI18n` product. Off unless listed, or `nativeI18n: true` on
 * `pluginSwift`.
 */
export function pluginSwiftNativeI18n(options: PluginSwiftOptions): Plugin {
	const name = 'molda/swift-native-i18n'
	const { directory, facade, module } = resolveSwiftOptions(options, name)

	return definePlugin({
		generate(document) {
			return generateNativeI18n(
				new SwiftContext(document, module, facade),
				directory,
			)
		},
		name,
	})
}

/** Types, validation, client and server-state helpers in one plugin: what an app usually wants. `query: false` leaves the helpers out; `nativeUI: true` adds the native-ui options; `nativeI18n: true` the words through native-i18n. */
export function pluginSwift(options: PluginSwiftOptions): Plugin {
	const name = 'molda/swift'
	const { directory, facade, module } = resolveSwiftOptions(options, name)

	return definePlugin({
		generate(document, context) {
			const swift = new SwiftContext(document, module, facade)

			return [
				...generateTypes(swift, directory),
				...generateValidation(swift, directory),
				...generateClient(swift, directory, {
					logger: context.logger,
					validation: true,
				}),
				...(options.query === false
					? []
					: generateQuery(swift, directory, context.logger)),
				...(options.nativeUI === true
					? generateNativeUI(swift, directory)
					: []),
				...(options.nativeI18n === true
					? generateNativeI18n(swift, directory)
					: []),
			]
		},
		name,
	})
}
