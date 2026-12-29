import { describe, expect, it } from 'vitest'

import { pluginSwiftQuery } from './index.js'

import { buildDocument } from '@/model/build-document.js'

const TEXT = {
	type: 'string',
}
const NULLABLE_TEXT = {
	type: [
		'string',
		'null',
	],
}
const ROLES = {
	items: TEXT,
	type: 'array',
}
const PAGINATED = {
	'x-pagination': {
		cursor: 'cursor',
		items: 'data',
		mode: 'cursor',
	},
}

/** The query helpers of one GET on `/roles`. */
async function helpersOf(
	operation: Record<string, unknown>,
	extraPaths: Record<string, unknown> = {},
	schemas: Record<string, unknown> = {},
): Promise<string> {
	const files = await pluginSwiftQuery({
		module: 'Things',
	}).generate(
		buildDocument({
			components: {
				schemas,
			},
			info: {
				title: 'Things',
				version: '1.0.0',
			},
			openapi: '3.1.0',
			paths: {
				'/roles': {
					get: {
						operationId: 'listRoles',
						responses: {},
						tags: [
							'role',
						],
						...operation,
					},
				},
				...extraPaths,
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

	return files.map((file) => file.content).join('\n')
}

const page = (schema: unknown) => ({
	'200': {
		content: {
			'application/json': {
				schema,
			},
		},
		description: 'One page',
	},
})

describe('molda/swift-query', () => {
	it('keys a read by wire name, a header left out and a required null written as null', async () => {
		const source = await helpersOf({
			parameters: [
				{
					in: 'query',
					name: 'owner_id',
					required: true,
					schema: NULLABLE_TEXT,
				},
				{
					in: 'header',
					name: 'X-Trace',
					schema: TEXT,
				},
			],
		})

		expect(source).toContain(
			'QueryKey(["role", "listRoles"], ["owner_id": Field(ownerId)])',
		)
		expect(source).toContain(
			'try await self.listRoles(ownerId: ownerId, xTrace: xTrace)',
		)
	})

	it('escapes the labels Swift does not take bare', async () => {
		const source = await helpersOf({
			parameters: [
				'var',
				'in',
			].map((name) => ({
				in: 'query',
				name,
				schema: TEXT,
			})),
		})

		expect(source).toContain('self.listRoles(`var`: varValue, in: inValue)')
	})

	it('names the page closure aside from parameters called cursor and response', async () => {
		const source = await helpersOf({
			...PAGINATED,
			parameters: [
				{
					in: 'query',
					name: 'cursor',
					schema: NULLABLE_TEXT,
				},
				{
					in: 'query',
					name: 'response',
					schema: TEXT,
				},
			],
			responses: page({
				properties: {
					cursor: NULLABLE_TEXT,
					data: ROLES,
				},
				required: [
					'data',
					'cursor',
				],
				type: 'object',
			}),
		})

		expect(source).toContain(
			'self.listRoles(cursor: pageCursor.map { Field.value($0) } ?? .absent, response: response)',
		)
		expect(source).toContain('{ pageResponse in pageResponse.cursor }')
		expect(source).toContain('{ pageResponse in pageResponse.data }')
	})

	it('reads an optional list as empty, and a cursor held as a Field through its value', async () => {
		const rolePage = {
			$ref: '#/components/schemas/RolePage',
		}
		const source = await helpersOf(
			{
				...PAGINATED,
				parameters: [
					{
						in: 'query',
						name: 'cursor',
						schema: TEXT,
					},
				],
				responses: page(rolePage),
			},
			{
				'/pages': {
					post: {
						operationId: 'savePage',
						requestBody: {
							content: {
								'application/json': {
									schema: rolePage,
								},
							},
						},
						responses: {},
					},
				},
			},
			{
				RolePage: {
					properties: {
						cursor: NULLABLE_TEXT,
						data: ROLES,
					},
					type: 'object',
				},
			},
		)

		expect(source).toContain('{ response in response.cursor.value }')
		expect(source).toContain('{ response in response.data ?? [] }')
	})

	it('reads a cursor through an optional union, bound aside from a parameter of its name', async () => {
		const source = await helpersOf({
			...PAGINATED,
			parameters: [
				{
					in: 'query',
					name: 'cursor',
					schema: TEXT,
				},
				{
					in: 'query',
					name: 'variant2',
					schema: TEXT,
				},
			],
			responses: page({
				properties: {
					data: ROLES,
					meta: {
						oneOf: [
							{
								properties: {
									page: {
										type: 'integer',
									},
								},
								type: 'object',
							},
							{
								properties: {
									cursor: TEXT,
								},
								type: 'object',
							},
						],
					},
				},
				type: 'object',
			}),
		})

		expect(source).toContain(
			'{ response in guard case .variant2(let pageVariant2)? = response.meta else { return nil }; return pageVariant2.cursor }',
		)
	})
})
