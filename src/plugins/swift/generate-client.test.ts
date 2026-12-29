import { describe, expect, it } from 'vitest'

import { pluginSwiftClient } from './index.js'

import { buildDocument } from '@/model/build-document.js'

const TEXT = {
	type: 'string',
}
const UUID = {
	format: 'uuid',
	type: 'string',
}
const FILE = {
	format: 'binary',
	type: 'string',
}
const FILTER = {
	properties: {
		name: TEXT,
	},
	type: 'object',
}
const NO_CONTENT = {
	'204': {
		description: 'Done',
	},
}

type Client = {
	source: string
	warnings: string[]
}

/** The Swift method of one operation on `path`, and what the plugin warned about. */
async function clientOf(
	operation: Record<string, unknown>,
	{ method = 'get', path = '/things' } = {},
): Promise<Client> {
	const warnings: string[] = []
	const files = await pluginSwiftClient({
		module: 'Things',
		validation: true,
	}).generate(
		buildDocument({
			info: {
				title: 'Things',
				version: '1.0.0',
			},
			openapi: '3.1.0',
			paths: {
				[path]: {
					[method]: {
						operationId: 'callThing',
						responses: NO_CONTENT,
						tags: [
							'thing',
						],
						...operation,
					},
				},
			},
		}),
		{
			logger: {
				info: () => undefined,
				warn: (message) => warnings.push(message),
			},
			output: '/output',
		},
	)

	return {
		source: files.find((file) => file.path.endsWith('ThingApi.swift'))!.content,
		warnings: warnings.filter((warning) => warning.includes('query parameter')),
	}
}

const answering = (schema: unknown, mediaType = 'application/json') => ({
	responses: {
		'200': {
			content: {
				[mediaType]: {
					schema,
				},
			},
			description: 'OK',
		},
	},
})
const sending = (schema: unknown, mediaType: string, required = true) => ({
	requestBody: {
		content: {
			[mediaType]: {
				schema,
			},
		},
		required,
	},
})

describe('query parameters in Swift', () => {
	it.each([
		[
			'a required list of text',
			{
				items: TEXT,
				type: 'array',
			},
			true,
			'request.appendQuery("value", value)',
		],
		[
			'a required list of numbers',
			{
				items: {
					type: 'integer',
				},
				type: 'array',
			},
			true,
			'request.appendQuery("value", value.map { HTTPRequest.queryValue($0) })',
		],
		[
			'an optional list of numbers',
			{
				items: {
					type: 'integer',
				},
				type: 'array',
			},
			false,
			'request.appendQuery("value", value?.map { HTTPRequest.queryValue($0) })',
		],
		[
			'an optional date',
			{
				format: 'date',
				type: 'string',
			},
			false,
			'request.appendQuery("value", value.map { HTTPRequest.queryValue($0) })',
		],
		[
			'a required boolean',
			{
				type: 'boolean',
			},
			true,
			'request.appendQuery("value", HTTPRequest.queryValue(value))',
		],
		[
			'a required nullable text, sent as null',
			{
				type: [
					'string',
					'null',
				],
			},
			true,
			'request.appendQuery("value", Field(value))',
		],
	])('writes %s', async (_, schema, required, statement) => {
		const { source, warnings } = await clientOf({
			parameters: [
				{
					in: 'query',
					name: 'value',
					required,
					schema,
				},
			],
		})

		expect(source).toContain(`        ${statement}\n`)
		expect(warnings).toEqual([])
	})

	it('tells an absent list from a null one', async () => {
		const { source } = await clientOf({
			parameters: [
				{
					in: 'query',
					name: 'days',
					schema: {
						items: {
							format: 'date',
							type: 'string',
						},
						type: [
							'array',
							'null',
						],
					},
				},
			],
		})

		expect(source).toContain('days: Field<[CalendarDate]> = .absent')
		expect(source).toContain(
			[
				'        switch days {',
				'        case .absent: break',
				'        case .null: request.appendQuery("days", Field<String>.null)',
				'        case .value(let values): request.appendQuery("days", values.map { HTTPRequest.queryValue($0) })',
				'        }',
			].join('\n'),
		)
	})

	it('writes an object as its JSON, and says so', async () => {
		const json = (expression: string) =>
			`String(decoding: (try? MoldaJSON.encoder().encode(${expression})) ?? Data(), as: UTF8.self)`
		const { source, warnings } = await clientOf({
			parameters: [
				{
					in: 'query',
					name: 'filter',
					required: true,
					schema: FILTER,
				},
				{
					in: 'query',
					name: 'sort',
					schema: FILTER,
				},
			],
		})

		expect(source).toContain(`request.appendQuery("filter", ${json('filter')})`)
		expect(source).toContain(
			`request.appendQuery("sort", sort.map { ${json('$0')} })`,
		)
		expect(warnings).toEqual([
			'molda/swift-client: the query parameter filter is not a scalar or a list of non-null scalars; it is written as its JSON',
			'molda/swift-client: the query parameter sort is not a scalar or a list of non-null scalars; it is written as its JSON',
		])
	})
})

describe('paths and headers in Swift', () => {
	it('joins a list by commas and keeps a placeholder no parameter fills', async () => {
		const { source } = await clientOf(
			{
				parameters: [
					{
						in: 'path',
						name: 'ids',
						schema: {
							items: UUID,
							type: 'array',
						},
					},
					{
						in: 'header',
						name: 'X-Trace',
						schema: {
							items: TEXT,
							type: 'array',
						},
					},
					{
						in: 'header',
						name: 'X-Scope',
						required: true,
						schema: TEXT,
					},
					{
						in: 'header',
						name: 'X-Plain',
						schema: TEXT,
					},
				],
			},
			{
				path: '/things/{ids}/{lost}',
			},
		)

		expect(source).toContain(
			'path: "/things/\\(HTTPRequest.escapePathParameter(ids.map { HTTPRequest.queryValue($0) }.joined(separator: ",")))/{lost}"',
		)
		expect(source).toContain(
			'request.headers["X-Trace"] = xTrace.map { $0.joined(separator: ",") }',
		)
		expect(source).toContain('request.headers["X-Scope"] = xScope\n')
		expect(source).toContain('request.headers["X-Plain"] = xPlain\n')
	})

	it('documents a described parameter on one line', async () => {
		const { source } = await clientOf({
			parameters: [
				{
					description: 'How\nmany',
					in: 'query',
					name: 'limit',
					schema: {
						type: 'integer',
					},
				},
			],
		})

		expect(source).toContain('    /// - Parameter limit: How many\n')
	})
})

describe('bodies in Swift', () => {
	it('sends text as its bytes and only when the caller gives one', async () => {
		const { source } = await clientOf(sending(TEXT, 'text/plain', false), {
			method: 'post',
		})

		expect(source).toContain(
			[
				'        if let body = body {',
				'            request.body = Data(body.utf8)',
				'            request.headers["content-type"] = "text/plain"',
				'        }',
			].join('\n'),
		)
	})

	it('sends a file as it is', async () => {
		const { source } = await clientOf(sending(FILE, 'image/png'), {
			method: 'post',
		})

		expect(source).toContain('        request.body = body\n')
	})

	it('checks a list before it is sent, and names the body and the request aside from the parameters', async () => {
		const { source } = await clientOf(
			{
				...sending(
					{
						items: TEXT,
						minItems: 1,
						type: 'array',
					},
					'application/json',
				),
				parameters: [
					'body',
					'requestBody',
					'request',
				].map((name) => ({
					in: 'query',
					name,
					schema: TEXT,
				})),
			},
			{
				method: 'post',
			},
		)

		expect(source).toContain('func callThing(httpRequestBody: [String], body: ')
		expect(source).toContain(
			'            context.array(httpRequestBody, minItems: 1)',
		)
		expect(source).toContain(
			'guard context.isValid else { throw MoldaError.validation(context.issues) }',
		)
		expect(source).toContain(
			'try self.client.encode(httpRequestBody, into: &httpRequest)',
		)
	})

	const parts = {
		properties: {
			files: {
				items: FILE,
				type: 'array',
			},
			ids: {
				items: UUID,
				type: 'array',
			},
			meta: FILTER,
			photo: FILE,
			stamps: {
				additionalProperties: {
					format: 'date-time',
					type: 'string',
				},
				type: 'object',
			},
			thumbnail: FILE,
			times: {
				additionalProperties: {
					format: 'date-time',
					type: 'string',
				},
				type: 'object',
			},
		},
		required: [
			'thumbnail',
			'times',
		],
		type: 'object',
	}

	it('writes each property of a multipart body as the part it is', async () => {
		const { source } = await clientOf(sending(parts, 'multipart/form-data'), {
			method: 'post',
		})

		expect(source).toContain(
			'form.append("photo", data: body.photo, fileName: "photo")',
		)
		expect(source).toContain(
			'for element in body.files ?? [] {\n            form.append("files", data: element, fileName: "files")',
		)
		expect(source).toContain(
			'form.append("ids", body.ids?.map { HTTPRequest.queryValue($0) })',
		)
		expect(source).toContain('try form.appendJSON("meta", body.meta)')
		expect(source).toContain(
			'try form.appendJSON("stamps", body.stamps.map { $0.mapValues { WireFormatted<DateTimeFormat>($0) } })',
		)
		expect(source).toContain(
			'try form.appendJSON("times", body.times.mapValues { WireFormatted<DateTimeFormat>($0) })',
		)
	})

	it('writes a file of a url-encoded form in base64 and an object as its JSON', async () => {
		const { source } = await clientOf(
			sending(parts, 'application/x-www-form-urlencoded'),
			{
				method: 'post',
			},
		)

		expect(source).toContain(
			'form.append("photo", body.photo?.base64EncodedString())',
		)
		expect(source).toContain(
			'form.append("thumbnail", body.thumbnail.base64EncodedString())',
		)
		expect(source).toContain(
			'form.append("meta", body.meta.map { String(decoding: (try? MoldaJSON.encoder().encode($0)) ?? Data(), as: UTF8.self) })',
		)
		expect(source).toContain(
			'form.append("times", String(decoding: (try? MoldaJSON.encoder().encode(body.times.mapValues { WireFormatted<DateTimeFormat>($0) })) ?? Data(), as: UTF8.self))',
		)
	})
})

describe('answers in Swift', () => {
	it('reads a file that may be missing from the raw bytes', async () => {
		const { source } = await clientOf(
			answering(
				{
					format: 'binary',
					type: [
						'string',
						'null',
					],
				},
				'image/png',
			),
		)

		expect(source).toContain('-> Data? {')
		expect(source).toContain('return response.isEmpty ? nil : response.body')
	})

	it.each([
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
			'WireFormatted<UUIDFormat>?',
			'wire.map { $0.value }',
		],
		[
			'a list of UUIDs',
			{
				items: UUID,
				type: 'array',
			},
			'[UUID]',
			'[WireFormatted<UUIDFormat>]',
			'wire.map { $0.value }',
		],
		[
			'a UUID',
			UUID,
			'UUID',
			'WireFormatted<UUIDFormat>',
			'wire.value',
		],
	])(
		'reads %s through its wire format',
		async (_, schema, type, wireType, value) => {
			const { source } = await clientOf(answering(schema))

			expect(source).toContain(`async throws(MoldaError) -> ${type} {`)
			expect(source).toContain(
				`let wire = try await self.client.send(request, expecting: ${wireType}.self, success: [200])\n        return ${value}\n`,
			)
		},
	)
})
