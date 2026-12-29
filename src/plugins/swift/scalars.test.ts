import { describe, expect, it } from 'vitest'

import { SwiftContext } from './context.js'
import { isPlainText, isScalar, mappedText, scalarText } from './scalars.js'

import { buildDocument } from '@/model/build-document.js'
import type { Schema } from '@/model/types.js'

const TEXT = {
	type: 'string',
}
const reference = (name: string) => ({
	$ref: `#/components/schemas/${name}`,
})

const context = new SwiftContext(
	buildDocument({
		components: {
			schemas: {
				Label: {
					oneOf: [
						TEXT,
						{
							type: 'integer',
						},
					],
				},
				Pet: {
					properties: {
						name: TEXT,
					},
					type: 'object',
				},
				PetOrText: {
					oneOf: [
						reference('Pet'),
						TEXT,
					],
				},
				Status: {
					enum: [
						'open',
					],
					type: 'string',
				},
			},
		},
		info: {
			title: 'Things',
			version: '1.0.0',
		},
		openapi: '3.1.0',
		paths: Object.fromEntries(
			[
				'Label',
				'PetOrText',
				'Status',
			].map((name) => [
				`/${name}`,
				{
					get: {
						responses: {
							'200': {
								content: {
									'application/json': {
										schema: reference(name),
									},
								},
								description: 'OK',
							},
						},
					},
				},
			]),
		),
	}),
	'Things',
)
const named = (name: string): Schema => ({
	kind: 'ref',
	name,
})
const inlineEnum = (value: string | number): Schema => ({
	cases: [
		{
			name: 'only',
			value,
		},
	],
	kind: 'enum',
	values: [
		value,
	],
	valueType: typeof value === 'number' ? 'integer' : 'string',
})

describe('scalars in Swift', () => {
	it.each([
		[
			'text',
			{
				kind: 'string',
			},
			'value',
		],
		[
			'an e-mail',
			{
				format: 'email',
				kind: 'string',
			},
			'value',
		],
		...(
			[
				'byte',
				'binary',
				'date',
				'date-time',
				'decimal',
				'uuid',
			] as const
		).map(
			(
				format,
			): [
				string,
				Schema,
				string,
			] => [
				`a ${format}`,
				{
					format,
					kind: 'string',
				},
				'HTTPRequest.queryValue(value)',
			],
		),
		[
			'a number',
			{
				format: 'double',
				kind: 'number',
			},
			'HTTPRequest.queryValue(value)',
		],
		[
			'a boolean',
			{
				kind: 'boolean',
			},
			'HTTPRequest.queryValue(value)',
		],
		[
			'a declared enum',
			named('Status'),
			'HTTPRequest.queryValue(value)',
		],
		[
			'an unnamed string enum',
			inlineEnum('open'),
			'value',
		],
		[
			'an unnamed integer enum',
			inlineEnum(1),
			'HTTPRequest.queryValue(value)',
		],
		[
			'a union of scalars',
			named('Label'),
			'value.description',
		],
	] as [
		string,
		Schema,
		string,
	][])('writes %s as text', (_, schema, text) => {
		expect(isScalar(context, schema)).toBe(true)
		expect(scalarText(context, 'value', schema)).toBe(text)
	})

	it.each([
		[
			'an object',
			named('Pet'),
		],
		[
			'a union that may hold an object',
			named('PetOrText'),
		],
		[
			'a union no type names',
			{
				kind: 'union',
				variants: [
					{
						name: 'text',
						schema: {
							kind: 'string',
						},
					},
				],
			},
		],
		[
			'a list',
			{
				items: {
					kind: 'string',
				},
				kind: 'array',
			},
		],
		[
			'any value',
			{
				kind: 'unknown',
			},
		],
	] as [
		string,
		Schema,
	][])('has no single text for %s', (_, schema) => {
		expect(isScalar(context, schema)).toBe(false)
	})

	it('maps an optional only when its text is not itself', () => {
		expect(
			isPlainText(context, {
				kind: 'string',
			}),
		).toBe(true)
		expect(
			mappedText(context, 'name', {
				kind: 'string',
			}),
		).toBe('name')
		expect(mappedText(context, 'label', named('Label'))).toBe(
			'label.map { $0.description }',
		)
	})
})
