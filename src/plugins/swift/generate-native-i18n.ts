import type { SwiftContext } from './context.js'

import { VALIDATION_MESSAGE_PREFIX } from '@/model/labels.js'
import type { GeneratedFile } from '@/plugin/types.js'

const INDENT = '    '

/** The imports of every file: native-i18n is imported here and nowhere else in the module. */
const IMPORTS = [
	'import Foundation',
	'import MoldaRuntime',
	'import NativeI18n',
	'',
]

/**
 * The words of the module through native-i18n (`nativeI18n: true`), under
 * `<directory>/Words/`: each generated enum, named or `<Operation>ErrorCode`,
 * gets `label` (no argument) on its values and on its `EnumOption`s, which
 * reads `TuryWords.current`, the app's registered words and then
 * native-i18n's own; and `ValidationIssue.message` reads the issue's
 * `messageKey` as native-i18n's `transfer.rowError.<key>`, react-i18n's
 * `transfer.rowError(code)`. The app passes no words map.
 */
export function generateNativeI18n(
	context: SwiftContext,
	directory: string,
): GeneratedFile[] {
	const files: GeneratedFile[] = []
	const enums: {
		typeName: string
		deprecated: boolean
	}[] = [
		...context.document.schemas
			.filter((named) => named.schema.kind === 'enum')
			.map((named) => ({
				deprecated: Boolean(named.deprecated || named.schema.deprecated),
				typeName: context.typeName(named.name, 'full'),
			})),
		...context.document.operations
			.filter((operation) => operation.errorCodeType !== undefined)
			.map((operation) => ({
				deprecated: false,
				typeName: context.errorCodeTypeName(operation),
			})),
	]

	for (const { deprecated, typeName } of enums) {
		const available = deprecated
			? [
					'@available(*, deprecated)',
				]
			: []

		files.push({
			content: [
				...IMPORTS,
				...available,
				`extension ${typeName} {`,
				`${INDENT}/// The value's words from native-i18n (\`TuryWords.current\`): the app's words for \`labelKey\`, else`,
				`${INDENT}/// native-i18n's own, else the raw value. A value this build does not know reads \`molda.enums.unknown\`.`,
				`${INDENT}public var label: String { label(${context.builtin('TuryWords')}.current.text) }`,
				'}',
				'',
				...available,
				`extension ${context.builtin('EnumOption')} where Value == ${typeName} {`,
				`${INDENT}/// The option's words from native-i18n, as \`${typeName}.label\` reads them: \`TurySelectOption(id: $0.id, label: $0.label)\`.`,
				`${INDENT}public var label: String { value.label }`,
				'}',
				'',
			].join('\n'),
			path: `${directory}/Words/${typeName}+Words.swift`,
		})
	}

	files.push({
		content: [
			...IMPORTS,
			`extension ${context.builtin('ValidationIssue')} {`,
			`${INDENT}/// The issue's words from native-i18n (\`TuryWords.current\`): \`${VALIDATION_MESSAGE_PREFIX}<messageKey>\`, the app's`,
			`${INDENT}/// words for it, else native-i18n's (react-i18n's \`transfer.rowError(code)\`), else \`messageKey\` itself.`,
			`${INDENT}public var message: String { ${context.builtin('TuryWords')}.current.text("${VALIDATION_MESSAGE_PREFIX}\\(messageKey)") ?? messageKey }`,
			'}',
			'',
		].join('\n'),
		path: `${directory}/Words/ValidationIssue+Words.swift`,
	})

	return files
}
