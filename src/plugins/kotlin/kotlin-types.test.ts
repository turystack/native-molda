import { describe, expect, it } from 'vitest'

import { pluginKotlin } from './index.js'
import { KotlinFile } from './kotlin-file.js'
import { SchemaIndex } from './kotlin-schemas.js'
import { KotlinTypes } from './kotlin-types.js'

import { buildDocument } from '@/model/build-document.js'
import type { Schema } from '@/model/types.js'

const STATUS = {
	enum: [
		'open',
		'closed',
	],
	type: 'string',
}
const TEXT = {
	type: 'string',
}

/** The Kotlin files of one GET answering `schema`, by file name. */
async function generated(schema: unknown): Promise<Record<string, string>> {
	const files = await pluginKotlin({
		packageName: 'com.acme.api',
	}).generate(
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
					Status: STATUS,
				},
			},
			info: {
				title: 'Things',
				version: '1.0.0',
			},
			openapi: '3.1.0',
			paths: {
				'/thing': {
					get: {
						operationId: 'getThing',
						responses: {
							'200': {
								content: {
									'application/json': {
										schema,
									},
								},
								description: 'OK',
							},
						},
						tags: [
							'thing',
						],
					},
				},
			},
		}),
		{
			logger: {
				info: () => undefined,
				warn: () => undefined,
			},
			output: '/output',
		},
	)

	return Object.fromEntries(
		files.map((file) => [
			file.path.split('/').at(-1)!,
			file.content,
		]),
	)
}

/** How the answer's class declares an optional property of `schema`. */
async function declarationOf(schema: Record<string, unknown>) {
	const files = await generated({
		properties: {
			value: schema,
		},
		type: 'object',
	})

	return /public val value: (.*),/.exec(files['GetThingResponse.kt']!)?.[1]
}

describe('a default in Kotlin', () => {
	it.each([
		[
			'a date',
			{
				...TEXT,
				default: '2026-01-02',
				format: 'date',
			},
			'LocalDate = LocalDate.parse("2026-01-02")',
		],
		[
			'a date-time',
			{
				...TEXT,
				default: '2026-01-02T03:04:05Z',
				format: 'date-time',
			},
			'Instant = Instant.parse("2026-01-02T03:04:05Z")',
		],
		[
			'a UUID',
			{
				...TEXT,
				default: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
				format: 'uuid',
			},
			'UUID = UUID.fromString("7c9e6679-7425-40de-944b-e07fc1f90ae7")',
		],
		[
			'a decimal string',
			{
				...TEXT,
				default: '10.50',
				format: 'decimal',
			},
			'BigDecimal = BigDecimal("10.50")',
		],
		[
			'a decimal number',
			{
				default: 0.1,
				format: 'decimal',
				type: 'number',
			},
			'BigDecimal = BigDecimal("0.1")',
		],
		[
			'text',
			{
				...TEXT,
				default: 'costs $1',
			},
			'String = "costs \\$1"',
		],
		[
			'an int32',
			{
				default: 3,
				format: 'int32',
				type: 'integer',
			},
			'Int = 3',
		],
		[
			'an int64',
			{
				default: 4,
				type: 'integer',
			},
			'Long = 4L',
		],
		[
			'a float',
			{
				default: 0.5,
				format: 'float',
				type: 'number',
			},
			'Float = 0.5f',
		],
		[
			'a double',
			{
				default: 2,
				type: 'number',
			},
			'Double = 2.0',
		],
		[
			'a boolean',
			{
				default: true,
				type: 'boolean',
			},
			'Boolean = true',
		],
		[
			'an enum',
			{
				$ref: '#/components/schemas/Status',
				default: 'closed',
			},
			'Status = Status.Closed',
		],
		[
			'a list',
			{
				default: [
					'a',
					'b',
				],
				items: TEXT,
				type: 'array',
			},
			'List<String> = listOf("a", "b")',
		],
		[
			'an empty list',
			{
				default: [],
				items: TEXT,
				type: 'array',
			},
			'List<String> = emptyList()',
		],
		[
			'an empty map',
			{
				additionalProperties: TEXT,
				default: {},
				type: 'object',
			},
			'Map<String, String> = emptyMap()',
		],
		[
			'null',
			{
				default: null,
				type: [
					'string',
					'null',
				],
			},
			'String? = null',
		],
	])('writes %s as a literal of its type', async (_, schema, declaration) => {
		expect(await declarationOf(schema)).toBe(declaration)
	})

	it.each([
		[
			'bytes',
			{
				...TEXT,
				default: 'aGk=',
				format: 'byte',
			},
			'ByteArray? = null',
		],
		[
			'a decimal that is no number',
			{
				...TEXT,
				default: 'ten',
				format: 'decimal',
			},
			'BigDecimal? = null',
		],
		[
			'a number on a string',
			{
				...TEXT,
				default: 1,
			},
			'String? = null',
		],
		[
			'a fraction on an integer',
			{
				default: 1.5,
				type: 'integer',
			},
			'Long? = null',
		],
		[
			'text on a number',
			{
				default: '1',
				type: 'number',
			},
			'Double? = null',
		],
		[
			'text on a boolean',
			{
				default: 'yes',
				type: 'boolean',
			},
			'Boolean? = null',
		],
		[
			'a value the enum lacks',
			{
				$ref: '#/components/schemas/Status',
				default: 'lost',
			},
			'Status? = null',
		],
		[
			'a union',
			{
				$ref: '#/components/schemas/Label',
				default: 'x',
			},
			'Label? = null',
		],
		[
			'a list with a wrong item',
			{
				default: [
					'a',
					1,
				],
				items: TEXT,
				type: 'array',
			},
			'List<String>? = null',
		],
		[
			'text on a list',
			{
				default: 'a',
				items: TEXT,
				type: 'array',
			},
			'List<String>? = null',
		],
		[
			'a map with entries',
			{
				additionalProperties: TEXT,
				default: {
					a: 'b',
				},
				type: 'object',
			},
			'Map<String, String>? = null',
		],
		[
			'any value',
			{
				default: 1,
			},
			'JsonElement? = null',
		],
	])(
		'leaves out %s, which has no literal of its type',
		async (_, schema, declaration) => {
			expect(await declarationOf(schema)).toBe(declaration)
		},
	)
})

describe('the serializer of an answer in Kotlin', () => {
	it.each([
		[
			'an int32',
			{
				format: 'int32',
				type: 'integer',
			},
			'Int',
			'Int.serializer()',
		],
		[
			'an int64',
			{
				type: 'integer',
			},
			'Long',
			'Long.serializer()',
		],
		[
			'a float',
			{
				format: 'float',
				type: 'number',
			},
			'Float',
			'Float.serializer()',
		],
		[
			'a double',
			{
				type: 'number',
			},
			'Double',
			'Double.serializer()',
		],
		[
			'a boolean',
			{
				type: 'boolean',
			},
			'Boolean',
			'Boolean.serializer()',
		],
		[
			'a date',
			{
				...TEXT,
				format: 'date',
			},
			'LocalDate',
			'LocalDate.serializer()',
		],
		[
			'a nullable string',
			{
				type: [
					'string',
					'null',
				],
			},
			'String?',
			'String.serializer().nullable',
		],
		[
			'a nullable UUID',
			{
				format: 'uuid',
				type: [
					'string',
					'null',
				],
			},
			'UUID?',
			'UuidSerializer.nullable',
		],
		[
			'any value',
			{},
			'JsonElement',
			'JsonElement.serializer()',
		],
		[
			'a declared type',
			{
				$ref: '#/components/schemas/Status',
			},
			'Status',
			'Status.serializer()',
		],
		[
			'a map',
			{
				additionalProperties: {
					type: 'boolean',
				},
				type: 'object',
			},
			'Map<String, Boolean>',
			'MapSerializer(String.serializer(), Boolean.serializer())',
		],
		[
			'a list of nullable date-times',
			{
				items: {
					format: 'date-time',
					type: [
						'string',
						'null',
					],
				},
				type: 'array',
			},
			'List<@Serializable(with = InstantSerializer::class) Instant?>',
			'ListSerializer(InstantSerializer.nullable)',
		],
	])('reads %s', async (_, schema, type, serializer) => {
		const { 'ThingApi.kt': api } = await generated(schema)

		expect(api).toContain(
			`public suspend fun getThing(): ${type} = httpClient.send(`,
		)
		expect(api).toContain(`\n        ${serializer},\n`)
	})
})

describe('a schema a hand-made model leaves unnamed', () => {
	const types = new KotlinTypes(
		new KotlinFile('com.acme.api', new Set()),
		new SchemaIndex({
			facadeName: 'ThingsApi',
			operations: [],
			schemas: [],
			servers: [],
			tags: [],
			title: 'Things',
			version: '1.0.0',
		}),
	)
	const enumOf = (values: (string | number)[]): Schema => ({
		cases: values.map((value) => ({
			name: `value${value}`,
			value,
		})),
		kind: 'enum',
		values,
		valueType: typeof values[0] === 'number' ? 'integer' : 'string',
	})

	it.each([
		[
			'a string enum',
			enumOf([
				'a',
			]),
			'String',
			'String.serializer()',
			'a',
			'"a"',
		],
		[
			'an integer enum',
			enumOf([
				1,
			]),
			'Long',
			'Long.serializer()',
			1,
			'1L',
		],
		[
			'an object',
			{
				kind: 'object',
				properties: [],
			} as Schema,
			'JsonObject',
			'JsonObject.serializer()',
			{},
			undefined,
		],
	])(
		'keeps the raw value of %s',
		(_, schema, text, serializer, value, literal) => {
			const type = types.typeOf(schema, 'response')

			expect(type.text).toBe(text)
			expect(types.serializerOf(schema, 'response')).toBe(serializer)
			expect(types.defaultOf(type, value, 'response')).toBe(literal)
		},
	)

	it('has no default of the other type for an enum', () => {
		expect(
			types.defaultOf(
				types.typeOf(
					enumOf([
						1,
					]),
					'response',
				),
				'a',
				'response',
			),
		).toBeUndefined()
		expect(
			types.defaultOf(
				types.typeOf(
					enumOf([
						'a',
					]),
					'response',
				),
				1,
				'response',
			),
		).toBeUndefined()
	})
})
