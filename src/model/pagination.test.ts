import { describe, expect, it } from 'vitest'

import { buildDocument } from '@/model/build-document.js'
import { MoldaModelError } from '@/model/errors.js'
import type { Operation } from '@/model/types.js'

const TEXT = {
	type: 'string',
}
const DATA = {
	items: TEXT,
	type: 'array',
}
const CURSOR = {
	properties: {
		next_cursor: TEXT,
	},
	type: 'object',
}

type Page = {
	parameter?: Record<string, unknown>
	/** The success body, or `undefined` for an answer without one. */
	body?: Record<string, unknown>
	schemas?: Record<string, unknown>
}

/** The model of `GET /roles`, paged by `next_cursor` over `data`. */
function paged({ body, parameter = TEXT, schemas = {} }: Page): Operation {
	const document = buildDocument({
		components: {
			schemas,
		},
		info: {
			title: 'Test',
			version: '1.0.0',
		},
		openapi: '3.1.0',
		paths: {
			'/roles': {
				get: {
					operationId: 'listRoles',
					parameters: [
						{
							in: 'query',
							name: 'next_cursor',
							schema: parameter,
						},
					],
					responses: {
						'200': {
							description: 'One page',
							...(body
								? {
										content: {
											'application/json': {
												schema: body,
											},
										},
									}
								: {}),
						},
					},
					'x-pagination': {
						cursor: 'next_cursor',
						items: 'data',
						mode: 'cursor',
					},
				},
			},
		},
	})

	return document.operations[0]!
}

function refusal(page: Page): string {
	try {
		paged(page)
	} catch (error) {
		expect(error).toBeInstanceOf(MoldaModelError)

		return (error as MoldaModelError).problems
			.map((problem) => problem.message)
			.join('\n')
	}

	throw new Error('Expected a MoldaModelError')
}

const pageOf = (properties: Record<string, unknown>) => ({
	properties: {
		data: DATA,
		...properties,
	},
	type: 'object',
})

describe('x-pagination', () => {
	it('finds the next cursor in an object of the page', () => {
		expect(
			paged({
				body: pageOf({
					meta: CURSOR,
				}),
			}).pagination?.nextCursorPath,
		).toEqual([
			{
				kind: 'property',
				schema: 'ListRolesResponse',
				wireName: 'meta',
			},
			{
				kind: 'property',
				schema: 'ListRolesResponseMeta',
				wireName: 'next_cursor',
			},
		])
	})

	it('follows references to the items and the cursor', () => {
		expect(
			paged({
				body: {
					$ref: '#/components/schemas/Page',
				},
				schemas: {
					Cursor: TEXT,
					Page: {
						properties: {
							data: {
								$ref: '#/components/schemas/Roles',
							},
							next_cursor: {
								$ref: '#/components/schemas/Cursor',
							},
						},
						type: 'object',
					},
					Roles: DATA,
				},
			}).pagination,
		).toMatchObject({
			itemsPath: [
				{
					kind: 'property',
					schema: 'Page',
					wireName: 'data',
				},
			],
			nextCursorPath: [
				{
					kind: 'property',
					schema: 'Page',
					wireName: 'next_cursor',
				},
			],
		})
	})

	it('refuses a cursor two variants of one union carry, since no single one holds it', () => {
		expect(
			refusal({
				body: pageOf({
					meta: {
						oneOf: [
							CURSOR,
							CURSOR,
						],
					},
				}),
			}),
		).toContain(
			"x-pagination's cursor next_cursor is not a property of the success body, nor of one of its properties",
		)
	})

	it.each([
		[
			'a formatted cursor parameter',
			{
				body: pageOf({
					next_cursor: TEXT,
				}),
				parameter: {
					format: 'uuid',
					type: 'string',
				},
			},
			"x-pagination's cursor parameter next_cursor must be a string with no format",
		],
		[
			'a success answer with no body',
			{},
			'x-pagination needs a success body that is an object, never null',
		],
		[
			'a success body that is a list',
			{
				body: DATA,
			},
			'x-pagination needs a success body that is an object, never null',
		],
		[
			'a numeric next cursor',
			{
				body: pageOf({
					next_cursor: {
						type: 'integer',
					},
				}),
			},
			"x-pagination's cursor next_cursor must be a string with no format in the success body",
		],
		[
			'a page component that does not exist',
			{
				body: {
					$ref: '#/components/schemas/Page',
				},
			},
			'references #/components/schemas/Page, which does not exist',
		],
	])('refuses %s', (_, page, message) => {
		expect(refusal(page)).toContain(message)
	})
})
