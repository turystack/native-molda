import type { SwiftContext } from './context.js'
import { escapeIdentifier, stringLiteral } from './naming.js'

import { enumLabelKey } from '@/model/labels.js'
import type { GeneratedFile } from '@/plugin/types.js'

const INDENT = '    '

/**
 * One file per named enum, `<directory>/Options/<Enum>+Options.swift`: the
 * `EnumOptions` conformance, the known values as `EnumOption`s (`id`, the
 * raw value as text; `labelKey`; the value). native-ui's options
 * (`TurySelectOption`, `TurySegmentOption`, `TuryChipGroupOption`) take an
 * `id` and a `label` string and nothing else, so the module never imports
 * native-ui: the app maps each option with its own words.
 */
export function generateNativeUI(
	context: SwiftContext,
	directory: string,
): GeneratedFile[] {
	const files: GeneratedFile[] = []

	for (const named of context.document.schemas) {
		if (named.schema.kind !== 'enum') {
			continue
		}

		const typeName = context.typeName(named.name, 'full')
		const namespace = named.labelNamespace ?? 'default'
		const cases = context.enumCases(named.schema)
		const deprecated = named.deprecated || named.schema.deprecated
		const option = context.builtin('EnumOption')
		const entries = named.schema.values.map((value, index) => {
			const caseName = cases[index]!

			return `${INDENT}${INDENT}${option}(id: ${stringLiteral(String(value))}, labelKey: ${stringLiteral(enumLabelKey(namespace, typeName, caseName))}, value: .${escapeIdentifier(caseName)}),`
		})

		files.push({
			content: [
				'import Foundation',
				'import MoldaRuntime',
				'',
				...(deprecated
					? [
							'@available(*, deprecated)',
						]
					: []),
				`extension ${typeName}: ${context.builtin('EnumOptions')} {`,
				`${INDENT}/// The known values as native-ui options, in the document's order: \`TurySelectOption(id: $0.id, label: $0.label(words))\`.`,
				`${INDENT}/// \`options(including:)\` adds a value this build does not know, with the neutral label.`,
				`${INDENT}public static let options: [${option}<${typeName}>] = [`,
				...entries,
				`${INDENT}]`,
				'}',
				'',
			].join('\n'),
			path: `${directory}/Options/${typeName}+Options.swift`,
		})
	}

	return files
}
