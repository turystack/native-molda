import { describe, expect, it } from 'vitest'

import { pluginKotlinNativeUI } from './plugin-native-ui.js'

import { enumLabelKey } from '@/model/labels.js'
import type { MoldaDocument } from '@/model/types.js'

/** A hand-made model: the builder always gives an enum its namespace. */
function documentWith(labelNamespace?: string): MoldaDocument {
	return {
		facadeName: 'ThingsApi',
		operations: [],
		schemas: [
			{
				name: 'Level',
				schema: {
					cases: [
						{
							name: 'value1',
							value: 1,
						},
					],
					kind: 'enum',
					values: [
						1,
					],
					valueType: 'integer',
				},
				...(labelNamespace
					? {
							labelNamespace,
						}
					: {}),
			},
			{
				name: 'Note',
				schema: {
					kind: 'string',
				},
			},
		],
		servers: [],
		tags: [],
		title: 'Things',
		version: '1.0.0',
	}
}

const generate = (document: MoldaDocument) =>
	pluginKotlinNativeUI({
		packageName: 'com.acme',
	}).generate(document, {
		logger: {
			info: () => undefined,
			warn: () => undefined,
		},
		output: '/output',
	})

describe('molda/kotlin-native-ui', () => {
	it('writes the options of enums only, an integer value as its digits', async () => {
		const files = await generate(documentWith('orders'))

		expect(files.map((file) => file.path)).toEqual([
			'com/acme/options/LevelOptions.kt',
		])
		expect(files[0]!.content).toContain(
			`EnumOption("1", "${enumLabelKey('orders', 'Level', 'value1')}", Level.Value1),`,
		)
		expect(files[0]!.content).toContain('(not an integer)')
	})

	it('files an enum without a namespace under default', async () => {
		const [file] = await generate(documentWith())

		expect(file!.content).toContain(
			`"${enumLabelKey('default', 'Level', 'value1')}"`,
		)
	})
})
