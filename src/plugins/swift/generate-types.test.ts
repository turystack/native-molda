import { describe, expect, it } from 'vitest'

import { pluginSwiftTypes } from './index.js'

import { buildDocument } from '@/model/build-document.js'
import type { MoldaDocument } from '@/model/types.js'

const TEXT = {
	type: 'string',
}
const UUID = {
	format: 'uuid',
	type: 'string',
}

function typesOf(document: MoldaDocument) {
	return pluginSwiftTypes({
		module: 'Things',
	}).generate(document, {
		logger: {
			info: () => undefined,
			warn: () => undefined,
		},
		output: '/output',
	})
}

/** The Swift source of `Thing`, a component one GET answers with. */
async function sourceOf(
	thing: unknown,
	schemas: Record<string, unknown> = {},
): Promise<string> {
	const files = await typesOf(
		buildDocument({
			components: {
				schemas: {
					Thing: thing,
					...schemas,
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
										schema: {
											$ref: '#/components/schemas/Thing',
										},
									},
								},
								description: 'OK',
							},
						},
					},
				},
			},
		}),
	)

	return files.find((file) => file.path.endsWith('/Types/Thing.swift'))!.content
}

describe('a Swift struct', () => {
	it('accepts only an object when it has no properties', async () => {
		const source = await sourceOf({
			additionalProperties: false,
			type: 'object',
		})

		expect(source).toContain('    public init() {}\n')
		expect(source).toContain(
			'guard case .object = try JSONValue(from: decoder) else {',
		)
		expect(source).toContain('try container.encode([String: JSONValue]())')
		expect(source).not.toContain('CodingKeys')
	})

	it('reads and writes a list through the format of its items', async () => {
		const source = await sourceOf({
			properties: {
				optional: {
					items: UUID,
					type: 'array',
				},
				required: {
					items: UUID,
					type: 'array',
				},
			},
			required: [
				'required',
			],
			type: 'object',
		})

		expect(source).toContain(
			'self.optional = try container.decodeIfPresent([WireFormatted<UUIDFormat>].self, forKey: .optional).map { $0.map { $0.value } }',
		)
		expect(source).toContain(
			'try container.encodeIfPresent(self.optional.map { $0.map { WireFormatted<UUIDFormat>($0) } }, forKey: .optional)',
		)
		expect(source).toContain(
			'try container.encode(self.required.map { WireFormatted<UUIDFormat>($0) }, forKey: .required)',
		)
	})

	it('falls back to the default only when the key is missing, for a nullable property', async () => {
		expect(
			await sourceOf({
				properties: {
					note: {
						default: 'none',
						type: [
							'string',
							'null',
						],
					},
				},
				type: 'object',
			}),
		).toContain(
			'self.note = try container.contains(.note) ? container.decodeIfPresent(String.self, forKey: .note) : "none"',
		)
	})
})

describe('a Swift union without a discriminator', () => {
	it('tries each variant in order, an enum only for the values it knows', async () => {
		const source = await sourceOf(
			{
				oneOf: [
					{
						$ref: '#/components/schemas/Status',
					},
					UUID,
					{
						$ref: '#/components/schemas/Pet',
					},
					{
						items: UUID,
						type: 'array',
					},
				],
			},
			{
				Pet: {
					properties: {
						name: TEXT,
					},
					type: 'object',
				},
				Status: {
					enum: [
						'open',
					],
					type: 'string',
				},
			},
		)
		const attempts = [
			...source.matchAll(/if let value = try\? (.*) \{\n/g),
		].map(([, attempt]) => attempt)

		expect(attempts).toEqual([
			'Status(from: decoder), value.isKnown',
			'decoder.singleValueContainer().decode(WireFormatted<UUIDFormat>.self).value',
			'Pet(from: decoder)',
			'decoder.singleValueContainer().decode([WireFormatted<UUIDFormat>].self).map { $0.value }',
		])
		expect(source).toContain('self = .unknown(try JSONValue(from: decoder))')
		expect(source).toContain(
			'case .variant2(let value): var container = encoder.singleValueContainer(); try container.encode(WireFormatted<UUIDFormat>(value))',
		)
		expect(source).not.toContain('CustomStringConvertible')
	})

	it('describes a union of scalars as the text a query writes', async () => {
		const source = await sourceOf({
			oneOf: [
				TEXT,
				{
					type: [
						'integer',
						'null',
					],
				},
			],
		})

		expect(source).toContain('extension Thing: CustomStringConvertible {')
		expect(source).toContain('case .variant1(let value): value\n')
		expect(source).toContain(
			'case .variant2(let value): value.map { HTTPRequest.queryValue($0) } ?? "null"\n',
		)
	})
})

describe('a Swift union with a discriminator', () => {
	it('reads a variant no value selects as unknown', async () => {
		const source = await sourceOf(
			{
				discriminator: {
					propertyName: 'kind',
				},
				oneOf: [
					{
						$ref: '#/components/schemas/Pet',
					},
					{
						properties: {
							size: TEXT,
						},
						type: 'object',
					},
					TEXT,
				],
			},
			{
				Pet: {
					properties: {
						kind: TEXT,
					},
					type: 'object',
				},
			},
		)

		expect(source).toContain('case "Pet": self = .pet(try Pet(from: decoder))')
		expect(source.match(/case ".*": self = /g)).toHaveLength(1)
		expect(source).toContain(
			'default: self = .unknown(try JSONValue(from: decoder))',
		)
	})
})

describe('a Swift enum of a hand-made model', () => {
	it('files its labels under default without a namespace, and ignores a fallback it lacks', async () => {
		const [file] = await typesOf({
			facadeName: 'ThingsApi',
			operations: [],
			schemas: [
				{
					name: 'Status',
					schema: {
						cases: [
							{
								name: 'open',
								value: 'open',
							},
						],
						fallback: 'lost',
						kind: 'enum',
						values: [
							'open',
						],
						valueType: 'string',
					},
				},
			],
			servers: [],
			tags: [],
			title: 'Things',
			version: '1.0.0',
		})

		expect(file!.content).toContain('case .`open`: "default.enums.Status.open"')
		expect(file!.content).not.toContain('static let fallback')
	})
})
