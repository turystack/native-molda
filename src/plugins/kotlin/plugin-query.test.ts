import { describe, expect, it } from 'vitest'

import { pluginKotlinQuery } from './index.js'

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

/** The query helpers of one operation on `/roles/{id}`. */
async function helpersOf(
	operation: Record<string, unknown>,
	extraPaths: Record<string, unknown> = {},
	schemas: Record<string, unknown> = {},
): Promise<string> {
	const files = await pluginKotlinQuery({
		packageName: 'com.acme',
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
				'/roles/{id}': {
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
const paginated = {
	'x-pagination': {
		cursor: 'cursor',
		items: 'data',
		mode: 'cursor',
	},
}

describe('molda/kotlin-query', () => {
	it('keys a read by wire name, a header left out and a required null written as null', async () => {
		const source = await helpersOf({
			parameters: [
				{
					in: 'path',
					name: 'id',
					schema: TEXT,
				},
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
			'QueryKey(listOf("role", "listRoles"), mapOf("id" to id, "owner_id" to (ownerId ?: Field.Null)))',
		)
		expect(source).toContain(
			'{ listRoles(id = id, ownerId = ownerId, xTrace = xTrace) }',
		)
	})

	it('names the page closure aside from parameters called cursor and response', async () => {
		const source = await helpersOf({
			...paginated,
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
			'{ pageCursor -> listRoles(cursor = pageCursor?.let { Field.Value(it) } ?: Field.Absent, response = response) },',
		)
		expect(source).toContain('{ pageResponse -> pageResponse.cursor },')
		expect(source).toContain('{ pageResponse -> pageResponse.data },')
	})

	it('reads an optional list as empty, and a cursor held as a Field through its value', async () => {
		const source = await helpersOf(
			{
				...paginated,
				parameters: [
					{
						in: 'query',
						name: 'cursor',
						schema: TEXT,
					},
				],
				responses: page({
					$ref: '#/components/schemas/RolePage',
				}),
			},
			{
				'/pages': {
					post: {
						operationId: 'savePage',
						requestBody: {
							content: {
								'application/json': {
									schema: {
										$ref: '#/components/schemas/RolePage',
									},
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

		expect(source).toContain('{ response -> response.cursor.valueOrNull() },')
		expect(source).toContain('{ response -> response.data.orEmpty() },')
	})

	it('reads a cursor inside an optional object through a safe call', async () => {
		const source = await helpersOf({
			...paginated,
			parameters: [
				{
					in: 'query',
					name: 'cursor',
					schema: TEXT,
				},
			],
			responses: page({
				properties: {
					data: ROLES,
					meta: {
						properties: {
							cursor: TEXT,
						},
						type: 'object',
					},
				},
				type: 'object',
			}),
		})

		expect(source).toContain('{ response -> response.meta?.cursor },')
	})
})
