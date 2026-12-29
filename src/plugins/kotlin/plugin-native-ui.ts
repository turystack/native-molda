import { KotlinGeneration } from './kotlin-generation.js'
import { enumCaseNames } from './kotlin-schemas.js'
import { kdoc, stringLiteral } from './kotlin-syntax.js'
import type { KotlinPluginOptions } from './options.js'

import { enumLabelKey } from '@/model/labels.js'
import {
	definePlugin,
	type GeneratedFile,
	type Plugin,
} from '@/plugin/types.js'

const INDENT = '    '

/**
 * `molda/kotlin-native-ui`: one file per named enum, `options/<Enum>Options.kt`
 * in the package, extending the enum's companion: `OrderStatus.options` (the
 * known values as `EnumOption`s: `id`, the raw value as text; `labelKey`; the
 * value), `OrderStatus.options(including = value)` and
 * `OrderStatus.fromOptionId(id)`. native-ui's options (`SelectOption`,
 * `SegmentOption`, `ChipGroupOption`) take an `id` and a `label` string and
 * nothing else, so the package never imports native-ui: the app maps each
 * option with its own words. Off unless listed, or `nativeUI = true` on
 * `pluginKotlin`.
 */
export function pluginKotlinNativeUI(options: KotlinPluginOptions): Plugin {
	return definePlugin({
		generate(document) {
			const generation = new KotlinGeneration(document, options)
			const files: GeneratedFile[] = []

			for (const named of document.schemas) {
				if (named.schema.kind !== 'enum') {
					continue
				}

				const file = generation.newFile()
				const types = generation.typesFor(file)
				const name = generation.index.className(named.name, 'response')
				const schema = named.schema
				const namespace = named.labelNamespace ?? 'default'
				const cases = enumCaseNames(schema.cases)
				const option = types.runtime('EnumOption')
				const list = `${types.use('kotlin.collections.List')}<${option}<${name}>>`
				const isInteger = schema.valueType === 'integer'
				const entries = schema.values.map(
					(value, index) =>
						`${INDENT}${option}(${stringLiteral(String(value))}, ${stringLiteral(enumLabelKey(namespace, name, schema.cases[index]!.name))}, ${name}.${cases[index]}),`,
				)
				// The runtime's serializer reads the id: an integer enum parses its digits.
				const fromOptionId = `${name}.Serializer.fromOptionId(id)`
				const source = [
					`private val knownOptions: ${list} = listOf(`,
					...entries,
					')',
					'',
					`${kdoc(
						[
							`The known values of [${name}] as native-ui options, in the document's order: \`SelectOption(id = it.id, label = it.label(words))\`.`,
						],
						'',
					)}public val ${name}.Companion.options: ${list} get() = knownOptions`,
					'',
					`${kdoc(
						[
							'The known options, plus [including] when this build does not know it, last and with the neutral label.',
						],
						'',
					)}public fun ${name}.Companion.options(including: ${name}?): ${list} = knownOptions.${types.file.useFunction('com.turystack.molda.runtime.including')}(including)`,
					'',
					`${kdoc(
						[
							`The value an option's \`id\` stands for: a known case, else \`Unknown\`; null when the text is not a raw value${isInteger ? ' (not an integer)' : ''}.`,
						],
						'',
					)}public fun ${name}.Companion.fromOptionId(id: ${types.use('kotlin.String')}): ${name}? = ${fromOptionId}`,
					'',
				].join('\n')

				files.push({
					content: file.render(source),
					path: generation.filePath(`options/${name}Options`),
				})
			}

			return generation.sorted(files)
		},
		name: 'molda/kotlin-native-ui',
	})
}
