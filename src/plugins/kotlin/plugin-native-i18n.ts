import { KotlinGeneration } from './kotlin-generation.js'
import { kdoc } from './kotlin-syntax.js'
import type { KotlinPluginOptions } from './options.js'

import { VALIDATION_MESSAGE_PREFIX } from '@/model/labels.js'
import {
	definePlugin,
	type GeneratedFile,
	type Plugin,
} from '@/plugin/types.js'

const TURY_WORDS = 'com.turystack.nativei18n.TuryWords'

/**
 * `molda/kotlin-native-i18n`: the words of the package through native-i18n.
 * One file per generated enum, named or `<Operation>ErrorCode`,
 * `words/<Enum>Words.kt`, with `label` (no argument) on its values and on its
 * `EnumOption`s, read from `TuryWords.current` (the app's registered words,
 * then native-i18n's own); and `words/ValidationIssueWords.kt` with
 * `ValidationIssue.message`, the issue's `messageKey` read as native-i18n's
 * `transfer.rowError.<key>`, react-i18n's `transfer.rowError(code)`. The
 * package then depends on native-i18n's `nativei18n` module, and the app
 * passes no words map. Off unless listed, or `nativeI18n = true` on
 * `pluginKotlin`.
 */
export function pluginKotlinNativeI18n(options: KotlinPluginOptions): Plugin {
	return definePlugin({
		generate(document) {
			const generation = new KotlinGeneration(document, options)
			const files: GeneratedFile[] = []
			const enums = [
				...document.schemas
					.filter((named) => named.schema.kind === 'enum')
					.map((named) => generation.index.className(named.name, 'response')),
				...document.operations.flatMap((operation) =>
					operation.errorCodeType
						? [
								operation.errorCodeType.name,
							]
						: [],
				),
			]

			for (const name of enums) {
				const file = generation.newFile()
				const types = generation.typesFor(file)
				const words = `${types.use(TURY_WORDS)}.current::text`
				const label = file.useFunction('com.turystack.molda.runtime.label')
				const source = [
					`${kdoc(
						[
							`The value's words from native-i18n (\`TuryWords.current\`): the app's words for \`labelKey\`, else native-i18n's own, else the raw value. A value this build does not know reads \`molda.enums.unknown\`.`,
						],
						'',
					)}public val ${name}.label: ${types.use('kotlin.String')} get() = ${label}(${words})`,
					'',
					`${kdoc(
						[
							`The option's words from native-i18n, as [${name}]'s \`label\` reads them: \`SelectOption(id = it.id, label = it.label)\`.`,
						],
						'',
					)}public val ${types.runtime('EnumOption')}<${name}>.label: ${types.use('kotlin.String')} get() = value.label`,
					'',
				].join('\n')

				files.push({
					content: file.render(source),
					path: generation.filePath(`words/${name}Words`),
				})
			}

			const file = generation.newFile()
			const types = generation.typesFor(file)
			const source = [
				`${kdoc(
					[
						`The issue's words from native-i18n (\`TuryWords.current\`): \`${VALIDATION_MESSAGE_PREFIX}<messageKey>\`, the app's words for it, else native-i18n's (react-i18n's \`transfer.rowError(code)\`), else \`messageKey\` itself.`,
					],
					'',
				)}public val ${types.runtime('ValidationIssue')}.message: ${types.use('kotlin.String')} get() = ${types.use(TURY_WORDS)}.current.text("${VALIDATION_MESSAGE_PREFIX}$messageKey") ?: messageKey`,
				'',
			].join('\n')

			files.push({
				content: file.render(source),
				path: generation.filePath('words/ValidationIssueWords'),
			})

			return generation.sorted(files)
		},
		name: 'molda/kotlin-native-i18n',
	})
}
