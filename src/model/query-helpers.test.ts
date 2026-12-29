import { describe, expect, it } from 'vitest'

import { buildDocument } from '@/model/build-document.js'
import { queryHelpers } from '@/model/query-helpers.js'

/** The helpers of the one tag the paths declare. */
function helpersOf(paths: Record<string, unknown>) {
	const document = buildDocument({
		info: {
			title: 'Test',
			version: '1.0.0',
		},
		openapi: '3.1.0',
		paths,
	})

	return queryHelpers(document, document.tags[0]!)
}

describe('queryHelpers', () => {
	it('gives a read a query and a write a mutation that invalidates its tag', () => {
		expect(
			helpersOf({
				'/pets': {
					get: {
						operationId: 'listPets',
						responses: {},
						tags: [
							'pets',
						],
					},
					post: {
						operationId: 'createPet',
						responses: {},
						tags: [
							'pets',
						],
					},
				},
			}),
		).toMatchObject([
			{
				invalidates: [
					[
						'pets',
					],
				],
				invalidatesParameter: 'invalidates',
				keyPath: [
					'pets',
					'createPet',
				],
				kind: 'mutation',
				name: 'createPetMutation',
			},
			{
				keyPath: [
					'pets',
					'listPets',
				],
				kind: 'query',
				name: 'listPetsQuery',
			},
		])
	})

	it('leaves out a read that sends a body', () => {
		expect(
			helpersOf({
				'/pets': {
					get: {
						operationId: 'searchPets',
						requestBody: {
							content: {
								'application/json': {
									schema: {
										type: 'string',
									},
								},
							},
						},
						responses: {},
					},
				},
			}),
		).toEqual([])
	})

	it('moves the override aside when a parameter is called invalidates', () => {
		const [helper] = helpersOf({
			'/pets': {
				post: {
					operationId: 'createPet',
					parameters: [
						{
							in: 'query',
							name: 'invalidates',
							schema: {
								type: 'string',
							},
						},
					],
					responses: {},
				},
			},
		})

		expect(helper?.invalidatesParameter).toBe('invalidatesKeys')
	})

	it('refuses a helper named like an operation, naming both', () => {
		expect(() =>
			helpersOf({
				'/a': {
					get: {
						operationId: 'listPets',
						responses: {},
						tags: [
							'pets',
						],
					},
				},
				'/b': {
					get: {
						operationId: 'listPetsQuery',
						responses: {},
						tags: [
							'pets',
						],
					},
				},
			}),
		).toThrow(
			/^the operation listPetsQuery and the query helper of listPets would both be \w+\.listPetsQuery; rename one operation$/,
		)
	})
})
