// `molda/kotlin`: pluginKotlin and its four plugins (types, validation,
// client, query). Generated code depends on `molda-runtime`, which exposes
// kotlinx.serialization, kotlinx.datetime, kotlinx.coroutines and Ktor core,
// and its query helpers on `molda-query`.

import type { KotlinPluginOptions } from './options.js'
import { pluginKotlinClient } from './plugin-client.js'
import { pluginKotlinNativeI18n } from './plugin-native-i18n.js'
import { pluginKotlinNativeUI } from './plugin-native-ui.js'
import { pluginKotlinQuery } from './plugin-query.js'
import { pluginKotlinTypes } from './plugin-types.js'
import { pluginKotlinValidation } from './plugin-validation.js'

import {
	definePlugin,
	type GeneratedFile,
	type Plugin,
} from '@/plugin/types.js'

export type { KotlinPluginOptions } from './options.js'

export {
	pluginKotlinClient,
	pluginKotlinNativeI18n,
	pluginKotlinNativeUI,
	pluginKotlinQuery,
	pluginKotlinTypes,
	pluginKotlinValidation,
}

/**
 * `molda/kotlin`: the Kotlin plugins as one, with one set of options and
 * validation wired in: types that implement `Validatable`, their rules, a
 * client that checks a body before sending it when
 * `ClientConfiguration.validateRequests` is on, and the server-state helpers
 * (`pluginKotlinQuery`, which need `molda-query`). `validation: false` drops
 * the rules and the checks; `query: false` drops the helpers; `nativeUI: true`
 * adds the native-ui options (`pluginKotlinNativeUI`); `nativeI18n: true` the
 * words through native-i18n (`pluginKotlinNativeI18n`). Each plugin can also
 * be listed alone.
 */
export function pluginKotlin(options: KotlinPluginOptions): Plugin {
	const shared: KotlinPluginOptions = {
		...options,
		validation: options.validation ?? true,
	}
	const plugins = [
		pluginKotlinTypes(shared),
		...(shared.validation
			? [
					pluginKotlinValidation(shared),
				]
			: []),
		pluginKotlinClient(shared),
		...(options.query === false
			? []
			: [
					pluginKotlinQuery(shared),
				]),
		...(options.nativeUI === true
			? [
					pluginKotlinNativeUI(shared),
				]
			: []),
		...(options.nativeI18n === true
			? [
					pluginKotlinNativeI18n(shared),
				]
			: []),
	]

	return definePlugin({
		async generate(document, context) {
			const files: GeneratedFile[] = []

			for (const plugin of plugins) {
				files.push(...(await plugin.generate(document, context)))
			}

			return files.sort((left, right) =>
				left.path < right.path ? -1 : left.path > right.path ? 1 : 0,
			)
		},
		name: 'molda/kotlin',
	})
}
