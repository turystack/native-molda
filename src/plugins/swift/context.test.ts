import { describe, expect, it } from 'vitest'

import { SwiftContext } from './context.js'

import type {
	MoldaDocument,
	NamedSchema,
	Operation,
	Schema,
} from '@/model/types.js'

/** A hand-made model, so a schema may break what the builder guarantees. */
function contextOf(schemas: NamedSchema[] = []): SwiftContext {
	const document: MoldaDocument = {
		facadeName: 'ThingsApi',
		operations: [],
		schemas,
		servers: [],
		tags: [],
		title: 'Things',
		version: '1.0.0',
	}

	return new SwiftContext(document, 'Things')
}

const TEXT: Schema = {
	kind: 'string',
}
const STATUS: Schema = {
	cases: [
		{
			name: 'waiting',
			value: 'waiting',
		},
		{
			name: 'default',
			value: 'default',
		},
	],
	kind: 'enum',
	values: [
		'waiting',
		'default',
	],
	valueType: 'string',
}
const LEVEL: Schema = {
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
}

describe('SwiftContext', () => {
	it.each([
		[
			'a true boolean',
			{
				default: true,
				kind: 'boolean',
			},
			'true',
		],
		[
			'an integer',
			{
				default: 3,
				format: 'int64',
				kind: 'integer',
			},
			'3',
		],
		[
			'a double',
			{
				default: 0.5,
				format: 'double',
				kind: 'number',
			},
			'0.5',
		],
		[
			'a fractional decimal, digit by digit',
			{
				default: 0.1,
				format: 'decimal',
				kind: 'number',
			},
			'Decimal(string: "0.1")!',
		],
		[
			'a whole decimal',
			{
				default: 2,
				format: 'decimal',
				kind: 'number',
			},
			'2',
		],
		[
			'text',
			{
				default: 'a "b"',
				kind: 'string',
			},
			'"a \\"b\\""',
		],
		[
			'a decimal string',
			{
				default: '10.50',
				format: 'decimal',
				kind: 'string',
			},
			'Decimal(string: "10.50")!',
		],
		[
			'a declared enum',
			{
				default: 'waiting',
				kind: 'ref',
				name: 'Status',
			},
			'.waiting',
		],
		[
			'a declared enum whose case is a keyword',
			{
				default: 'default',
				kind: 'ref',
				name: 'Status',
			},
			'.`default`',
		],
		[
			'an unnamed string enum',
			{
				...STATUS,
				default: 'waiting',
			},
			'"waiting"',
		],
		[
			'an unnamed integer enum',
			{
				...LEVEL,
				default: 1,
			},
			'1',
		],
		[
			'an empty list',
			{
				default: [],
				items: TEXT,
				kind: 'array',
			},
			'[]',
		],
		[
			'an empty map',
			{
				default: {},
				kind: 'map',
				values: TEXT,
			},
			'[:]',
		],
	] as [
		string,
		Schema,
		string,
	][])('writes the default of %s', (_, schema, literal) => {
		const context = contextOf([
			{
				name: 'Status',
				schema: STATUS,
			},
		])

		expect(context.defaultLiteral(schema)).toBe(literal)
	})

	it.each([
		[
			'no default',
			TEXT,
		],
		[
			'text on a boolean',
			{
				default: 'yes',
				kind: 'boolean',
			},
		],
		[
			'a fraction on an integer',
			{
				default: 1.5,
				format: 'int64',
				kind: 'integer',
			},
		],
		[
			'text on a number',
			{
				default: '1',
				format: 'double',
				kind: 'number',
			},
		],
		[
			'a number on a string',
			{
				default: 1,
				kind: 'string',
			},
		],
		[
			'a date, which has no literal',
			{
				default: '2026-01-02',
				format: 'date',
				kind: 'string',
			},
		],
		[
			'a decimal string that is no number',
			{
				default: 'ten',
				format: 'decimal',
				kind: 'string',
			},
		],
		[
			'a value the enum lacks',
			{
				default: 'lost',
				kind: 'ref',
				name: 'Status',
			},
		],
		[
			'a boolean on an unnamed enum',
			{
				...STATUS,
				default: true,
			},
		],
		[
			'a list with items',
			{
				default: [
					'a',
				],
				items: TEXT,
				kind: 'array',
			},
		],
		[
			'a map with entries',
			{
				default: {
					a: 'b',
				},
				kind: 'map',
				values: TEXT,
			},
		],
		[
			'a list on a map',
			{
				default: [],
				kind: 'map',
				values: TEXT,
			},
		],
		[
			'any value',
			{
				default: 1,
				kind: 'unknown',
			},
		],
	] as [
		string,
		Schema,
	][])('writes no default for %s', (_, schema) => {
		const context = contextOf([
			{
				name: 'Status',
				schema: STATUS,
			},
		])

		expect(context.defaultLiteral(schema)).toBeUndefined()
	})

	it.each([
		[
			'an int32',
			{
				format: 'int32',
				kind: 'integer',
			},
			'Int32',
		],
		[
			'a float',
			{
				format: 'float',
				kind: 'number',
			},
			'Float',
		],
		[
			'a string enum',
			STATUS,
			'String',
		],
		[
			'an integer enum',
			LEVEL,
			'Int',
		],
		[
			'an object',
			{
				kind: 'object',
				properties: [],
			},
			'[String: JSONValue]',
		],
		[
			'a union',
			{
				kind: 'union',
				variants: [],
			},
			'JSONValue',
		],
		[
			'a map of nullable text',
			{
				kind: 'map',
				values: {
					...TEXT,
					nullable: true,
				},
			},
			'[String: String?]',
		],
		[
			'a list of any value',
			{
				items: {
					kind: 'unknown',
					nullable: true,
				},
				kind: 'array',
			},
			'[JSONValue]',
		],
	] as [
		string,
		Schema,
		string,
	][])('types %s that has no name', (_, schema, type) => {
		expect(contextOf().baseType(schema, 'full')).toBe(type)
	})

	it('crosses JSON through the format of what a container holds', () => {
		const dates = contextOf().coding(
			{
				kind: 'map',
				values: {
					format: 'date-time',
					kind: 'string',
					nullable: true,
				},
			},
			'full',
		)

		expect(dates.valueType).toBe('[String: Date?]')
		expect(dates.wireType).toBe('[String: WireFormatted<DateTimeFormat>?]')
		expect(dates.toValue('wire')).toBe('wire.mapValues { $0.map { $0.value } }')
		expect(dates.toWire('value')).toBe(
			'value.mapValues { $0.map { WireFormatted<DateTimeFormat>($0) } }',
		)
	})

	it('leaves a list of nullable text as it is', () => {
		const names = contextOf().elementCoding(
			{
				items: TEXT,
				kind: 'array',
				nullable: true,
			},
			'full',
		)

		expect(names).toMatchObject({
			formatted: false,
			wireType: '[String]?',
		})
		expect(names.toWire('value')).toBe('value')
	})

	it('sorts the declarations by type name', () => {
		expect(
			contextOf([
				{
					name: 'Status',
					schema: STATUS,
				},
				{
					name: 'Level',
					schema: LEVEL,
				},
			])
				.declarations()
				.map((declaration) => declaration.typeName),
		).toEqual([
			'Level',
			'Status',
		])
	})

	it('refuses a model that breaks its own rules, naming the schema', () => {
		const context = contextOf([
			{
				name: 'Loop',
				schema: {
					kind: 'ref',
					name: 'Loop',
				},
			},
		])

		expect(() =>
			context.resolve({
				kind: 'ref',
				name: 'Loop',
			}),
		).toThrow('The schema Loop refers to itself only through references')
		expect(() =>
			context.resolve({
				kind: 'ref',
				name: 'Lost',
			}),
		).toThrow('The model refers to a schema named Lost it does not declare')
		expect(() =>
			context.errorCodeTypeName({
				id: 'listRoles',
			} as Operation),
		).toThrow('listRoles declares no error codes')
		expect(() =>
			contextOf([
				{
					name: 'Self',
					schema: TEXT,
				},
			]),
		).toThrow(
			'The schema Self would be a Swift type named like a keyword; rename the component',
		)
	})
})
