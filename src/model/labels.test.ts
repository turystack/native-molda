import { describe, expect, it } from 'vitest'

import { buildDocument } from '@/model/build-document.js'
import {
	enumLabelKey,
	enumLabels,
	UNKNOWN_ENUM_LABEL_KEY,
} from '@/model/labels.js'
import type { MoldaDocument } from '@/model/types.js'

function documentOf(
	paths: Record<string, unknown>,
	schemas: Record<string, unknown>,
): MoldaDocument {
	return buildDocument({
		components: {
			schemas,
		},
		info: {
			title: 'Labels',
			version: '1.0.0',
		},
		openapi: '3.1.0',
		paths,
	})
}

const answer = (schema: unknown) => ({
	'200': {
		content: {
			'application/json': {
				schema,
			},
		},
		description: 'OK',
	},
})

function namespaceOf(
	document: MoldaDocument,
	name: string,
): string | undefined {
	return document.schemas.find((named) => named.name === name)?.labelNamespace
}

describe('enum label keys', () => {
	it('spells a key from the namespace, the type and the case name', () => {
		expect(enumLabelKey('order', 'OrderStatus', 'shipped')).toBe(
			'order.enums.OrderStatus.shipped',
		)
		expect(UNKNOWN_ENUM_LABEL_KEY).toBe('molda.enums.unknown')
	})

	it('gives an enum the tag of the first operation that reaches it, through properties, items and variants', () => {
		const document = documentOf(
			{
				'/pets': {
					get: {
						operationId: 'listPets',
						responses: answer({
							items: {
								$ref: '#/components/schemas/Pet',
							},
							type: 'array',
						}),
						tags: [
							'pet',
						],
					},
				},
				'/stores': {
					get: {
						operationId: 'listStores',
						responses: answer({
							$ref: '#/components/schemas/Store',
						}),
						tags: [
							'store-front',
						],
					},
				},
			},
			{
				Kind: {
					enum: [
						'cat',
						'dog',
					],
					type: 'string',
				},
				Pet: {
					properties: {
						kind: {
							$ref: '#/components/schemas/Kind',
						},
						status: {
							enum: [
								'available',
								'console:member.invite',
							],
							type: 'string',
						},
					},
					type: 'object',
				},
				Store: {
					properties: {
						opening: {
							$ref: '#/components/schemas/Weekday',
						},
						pets: {
							items: {
								$ref: '#/components/schemas/Pet',
							},
							type: 'array',
						},
					},
					type: 'object',
				},
				Weekday: {
					enum: [
						1,
						2,
					],
					type: 'integer',
				},
			},
		)

		// `pet` sorts before `store-front`: what both reach belongs to `pet`.
		expect(namespaceOf(document, 'Kind')).toBe('pet')
		expect(namespaceOf(document, 'PetStatus')).toBe('pet')
		expect(namespaceOf(document, 'Weekday')).toBe('storeFront')
		expect(namespaceOf(document, 'Pet')).toBeUndefined()
		expect(
			enumLabels(document).find((labels) => labels.typeName === 'PetStatus'),
		).toEqual({
			cases: [
				{
					labelKey: 'pet.enums.PetStatus.available',
					name: 'available',
					value: 'available',
				},
				{
					// The case name, never the raw value: its `.` would nest one level more.
					labelKey: 'pet.enums.PetStatus.consoleMemberInvite',
					name: 'consoleMemberInvite',
					value: 'console:member.invite',
				},
			],
			namespace: 'pet',
			typeName: 'PetStatus',
		})
		expect(
			enumLabels(document).find((labels) => labels.typeName === 'Weekday')
				?.cases[0]?.labelKey,
		).toBe('storeFront.enums.Weekday.value1')
	})

	it('reads a parameter enum and an error-code enum under their operation tag', () => {
		const document = documentOf(
			{
				'/orders': {
					get: {
						operationId: 'listOrders',
						parameters: [
							{
								in: 'query',
								name: 'status',
								schema: {
									enum: [
										'open',
									],
									type: 'string',
								},
							},
						],
						responses: {
							...answer({
								type: 'string',
							}),
							'409': {
								description: 'Conflict',
								'x-error-codes': [
									'order.limit_reached',
								],
							},
						},
						tags: [
							'order',
						],
					},
				},
			},
			{},
		)

		expect(namespaceOf(document, 'ListOrdersStatus')).toBe('order')
		expect(
			enumLabels(document).map((labels) => labels.cases[0]?.labelKey),
		).toEqual([
			'order.enums.ListOrdersStatus.open',
			'order.enums.ListOrdersErrorCode.orderLimitReached',
		])
	})
})
