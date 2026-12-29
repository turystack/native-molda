import path from 'node:path'

import { beforeAll, describe, expect, it } from 'vitest'

import { loadInput } from '@/input/load-input.js'
import { buildDocument } from '@/model/build-document.js'
import {
	isIdempotentOperation,
	type MoldaDocument,
	type NamedSchema,
	type Operation,
	type Schema,
} from '@/model/types.js'

const FIXTURES = path.resolve(import.meta.dirname, '../../fixtures')

async function modelOf(file: string): Promise<MoldaDocument> {
	const input = await loadInput(
		{
			path: file,
		},
		{
			workingDirectory: FIXTURES,
		},
	)

	return buildDocument(input.document)
}

function named(document: MoldaDocument, name: string): NamedSchema {
	const found = document.schemas.find((schema) => schema.name === name)

	if (!found) {
		throw new Error(`No schema ${name}`)
	}

	return found
}

function operation(document: MoldaDocument, id: string): Operation {
	const found = document.operations.find((candidate) => candidate.id === id)

	if (!found) {
		throw new Error(`No operation ${id}`)
	}

	return found
}

function propertiesOf(schema: Schema): Record<string, Schema> {
	if (schema.kind !== 'object') {
		throw new Error(`Expected an object, got ${schema.kind}`)
	}

	return Object.fromEntries(
		schema.properties.map((property) => [
			property.wireName,
			property.schema,
		]),
	)
}

describe('cats.yaml (3.0, discriminated union)', () => {
	let document: MoldaDocument

	beforeAll(async () => {
		document = await modelOf('cats.yaml')
	})

	it('has the five schemas and two operations', () => {
		expect(
			document.schemas.map((schema) => `${schema.name}:${schema.schema.kind}`),
		).toEqual([
			'Cat:object',
			'Dog:object',
			'DogBreed:enum',
			'Pet:union',
			'ProblemDetails:object',
		])
		expect(
			document.operations.map(
				(candidate) =>
					`${candidate.tag} ${candidate.method} ${candidate.path} ${candidate.id}`,
			),
		).toEqual([
			'pet post /pets createPet',
			'pet get /pets/{petId} getPet',
		])
		expect(document.servers).toEqual([
			'https://api.example.com',
		])
	})

	it('maps Pet as a union discriminated by pet_type', () => {
		expect(named(document, 'Pet').schema).toEqual({
			discriminator: {
				mapping: [
					{
						schema: 'Cat',
						value: 'cat',
					},
					{
						schema: 'Dog',
						value: 'dog',
					},
				],
				property: 'pet_type',
			},
			kind: 'union',
			variants: [
				{
					name: 'cat',
					schema: {
						kind: 'ref',
						name: 'Cat',
					},
				},
				{
					name: 'dog',
					schema: {
						kind: 'ref',
						name: 'Dog',
					},
				},
			],
		})
	})

	it('keeps the rules of Cat and the 3.0 exclusive bound of Dog', () => {
		const cat = propertiesOf(named(document, 'Cat').schema)

		expect(cat.name).toEqual({
			kind: 'string',
			maxLength: 40,
			minLength: 2,
			pattern: '^[A-Za-z ]+$',
		})
		expect(cat.lives).toEqual({
			format: 'int64',
			kind: 'integer',
			maximum: 9,
			minimum: 1,
		})
		expect(cat.nicknames).toEqual({
			items: {
				kind: 'string',
			},
			kind: 'array',
			maxItems: 3,
		})
		expect(cat.hunts).toEqual({
			default: true,
			kind: 'boolean',
		})
		expect(cat.birth_date).toEqual({
			format: 'date',
			kind: 'string',
		})
		expect(propertiesOf(named(document, 'Dog').schema).weight_kg).toEqual({
			exclusiveMinimum: 0,
			format: 'double',
			kind: 'number',
		})
		expect(
			propertiesOf(named(document, 'ProblemDetails').schema).fields,
		).toEqual({
			kind: 'map',
			values: {
				kind: 'string',
			},
		})
	})

	it('reads the operations', () => {
		const createPet = operation(document, 'createPet')

		expect(createPet.body).toEqual({
			contentType: 'json',
			mediaType: 'application/json',
			required: true,
			schema: {
				kind: 'ref',
				name: 'Pet',
			},
		})
		expect(createPet.success?.status).toBe(201)
		expect(createPet.responses.map((response) => response.status)).toEqual([
			201,
			422,
		])
		expect(operation(document, 'getPet').parameters).toEqual([
			{
				location: 'path',
				name: 'petId',
				required: true,
				schema: {
					format: 'uuid',
					kind: 'string',
				},
				wireName: 'petId',
			},
		])
	})
})

describe('petstore.yaml (3.0, the Swagger sample)', () => {
	let document: MoldaDocument

	beforeAll(async () => {
		document = await modelOf('petstore.yaml')
	})

	it('has 19 operations in three tags and nine schemas', () => {
		expect(document.operations).toHaveLength(19)
		expect(document.tags.map((tag) => tag.identifier)).toEqual([
			'pet',
			'store',
			'user',
		])
		expect(document.tags[0]?.description).toBe('Everything about your Pets')
		expect(document.schemas.map((schema) => schema.name)).toEqual([
			'ApiResponse',
			'Category',
			'FindPetsByStatusStatus',
			'Order',
			'OrderStatus',
			'Pet',
			'PetStatus',
			'Tag',
			'User',
		])
	})

	it('reads the inline enum parameter, the raw upload and the inventory map', () => {
		expect(operation(document, 'findPetsByStatus').parameters[0]).toEqual({
			location: 'query',
			name: 'status',
			required: true,
			schema: {
				default: 'available',
				description: 'Status values that need to be considered for filter',
				kind: 'ref',
				name: 'FindPetsByStatusStatus',
			},
			wireName: 'status',
		})
		expect(operation(document, 'uploadFile').body).toEqual({
			contentType: 'binary',
			mediaType: 'application/octet-stream',
			required: false,
			schema: {
				format: 'binary',
				kind: 'string',
			},
		})
		expect(operation(document, 'getInventory').success?.schema).toEqual({
			kind: 'map',
			values: {
				format: 'int32',
				kind: 'integer',
			},
		})
		expect(operation(document, 'getInventory').extensions).toEqual({
			'x-swagger-router-controller': 'OrderController',
		})
	})

	it('prefers JSON among JSON, XML and form bodies and keeps default responses', () => {
		const updatePet = operation(document, 'updatePet')

		expect(updatePet.body?.contentType).toBe('json')
		expect(updatePet.responses.map((response) => response.status)).toEqual([
			200,
			400,
			404,
			422,
			'default',
		])
		expect(updatePet.success?.contentType).toBe('application/json')
	})
})

describe('turystack-console.json (3.0, a Turystack contract)', () => {
	let document: MoldaDocument

	beforeAll(async () => {
		document = await modelOf('turystack-console.json')
	})

	it('has 35 operations in the console tags', () => {
		expect(document.operations).toHaveLength(35)
		expect(document.tags.map((tag) => tag.name)).toEqual([
			'Invitation',
			'Member',
			'Organization',
			'Password',
			'Permission',
			'Profile',
			'Role',
			'Session',
			'Verification',
			'Workspace',
		])
		expect(document.title).toBe('Acme · console')
	})

	it('names operations from the snake_case operationIds and keeps x-impact / x-can', () => {
		const removeMember = operation(
			document,
			'delete_console_members_membership_id',
		)

		expect(removeMember).toMatchObject({
			extensions: {
				'x-can': 'guarded',
				'x-impact': 'read',
			},
			method: 'delete',
			name: 'deleteConsoleMembersMembershipId',
			path: '/api/v1/console/members/{membership_id}',
			tag: 'Member',
		})
		expect(removeMember.success).toEqual({
			status: 204,
		})
	})

	it('names the entities and the page meta as components, and reads number-or-string query parameters as a union', () => {
		const listInvitations = operation(document, 'get_console_invitations')

		expect(listInvitations.success?.schema).toEqual({
			kind: 'ref',
			name: 'GetConsoleInvitationsResponse',
		})
		expect(
			propertiesOf(named(document, 'GetConsoleInvitationsResponse').schema),
		).toEqual({
			data: {
				items: {
					kind: 'ref',
					name: 'Invitation',
				},
				kind: 'array',
			},
			meta: {
				kind: 'ref',
				name: 'PaginationMeta',
			},
		})
		// The contract's `.meta({ id })` components: one page-or-cursor union, discriminated by `mode`.
		expect(named(document, 'PaginationMeta').schema).toEqual({
			discriminator: {
				mapping: [
					{
						schema: 'PaginationMetaPage',
						value: 'page',
					},
					{
						schema: 'PaginationMetaCursor',
						value: 'cursor',
					},
				],
				property: 'mode',
			},
			kind: 'union',
			variants: [
				{
					name: 'page',
					schema: {
						kind: 'ref',
						name: 'PaginationMetaPage',
					},
				},
				{
					name: 'cursor',
					schema: {
						kind: 'ref',
						name: 'PaginationMetaCursor',
					},
				},
			],
		})
		expect(
			propertiesOf(named(document, 'Invitation').schema).workspace,
		).toEqual({
			kind: 'ref',
			name: 'InvitationWorkspace',
			nullable: true,
		})
		expect(named(document, 'GetConsoleInvitationsLimit').schema).toEqual({
			kind: 'union',
			variants: [
				{
					name: 'variant1',
					schema: {
						format: 'double',
						kind: 'number',
					},
				},
				{
					name: 'variant2',
					schema: {
						kind: 'string',
					},
				},
			],
		})
	})

	it('walks the four cursor lists to next_cursor inside the cursor variant of meta, as contractDocument publishes x-pagination', () => {
		const paginated = document.operations
			.filter((candidate) => candidate.pagination)
			.map((candidate) => candidate.name)

		expect(paginated).toEqual([
			'getConsoleInvitations',
			'getConsoleMembers',
			'getConsoleRoles',
			'getConsoleWorkspaces',
		])
		expect(operation(document, 'get_console_roles').pagination).toMatchObject({
			cursorParameter: 'nextCursor',
			nextCursorPath: [
				{
					kind: 'property',
					schema: 'GetConsoleRolesResponse',
					wireName: 'meta',
				},
				{
					kind: 'variant',
					schema: 'PaginationMeta',
					variant: 'cursor',
				},
				{
					kind: 'property',
					schema: 'PaginationMetaCursor',
					wireName: 'next_cursor',
				},
			],
		})
	})

	it('keeps the Exception component every error answer narrows, its codes per operation', () => {
		expect(document.schemas.map((schema) => schema.name)).toContain('Exception')
		expect(document.schemas).toHaveLength(90)
		expect(
			operation(document, 'delete_console_members_membership_id').errorCodes,
		).toEqual([
			'iam.last_owner',
			'iam.membership_not_found',
			'validation.invalid_payload',
		])
	})

	it('reads the PATCH body with its optional fields', () => {
		const patchOrganization = operation(
			document,
			'patch_console_organizations_organization_id',
		)
		const body = named(document, 'PatchConsoleOrganizationsOrganizationIdBody')

		expect(patchOrganization.body?.schema).toEqual({
			kind: 'ref',
			name: 'PatchConsoleOrganizationsOrganizationIdBody',
		})
		expect(
			body.schema.kind === 'object' &&
				body.schema.properties.map(
					(property) => `${property.name}:${property.required}`,
				),
		).toEqual([
			'name:false',
			'slug:false',
			'workspaceMode:false',
		])
	})
})

describe('edge-cases.yaml (3.1, every rule)', () => {
	let document: MoldaDocument

	beforeAll(async () => {
		document = await modelOf('edge-cases.yaml')
	})

	it('has the schemas and operations, the external file hoisted as Attachment, Audited flattened away', () => {
		expect(document.schemas.map((schema) => schema.name)).toEqual([
			'Attachment',
			'CardPayment',
			'CardPaymentMethod',
			'Exception',
			'ListOrdersResponse',
			'ListOrdersStatus',
			'Money',
			'Order',
			'OrderConflict',
			'OrderInput',
			'OrderInputLines',
			'OrderKind',
			'OrderLines',
			'OrderStatus',
			'Payment',
			'PixPayment',
			'PixPaymentMethod',
			'Priority',
			'UpdateOrderBody',
			'UploadAttachmentBody',
		])
		expect(
			document.operations.map(
				(candidate) => `${candidate.tag}.${candidate.id}`,
			),
		).toEqual([
			'Order.createOrder',
			'Order.listOrders',
			'Order.post_orders_order_id_cancel',
			'Order.updateOrder',
			'Upload.downloadAttachment',
			'Upload.uploadAttachment',
			'default.health',
		])
		expect(propertiesOf(named(document, 'Order').schema).attachment).toEqual({
			kind: 'ref',
			name: 'Attachment',
		})
		expect(operation(document, 'uploadAttachment').success?.schema).toEqual({
			kind: 'ref',
			name: 'Attachment',
		})
		expect(propertiesOf(named(document, 'Attachment').schema).content).toEqual({
			format: 'byte',
			kind: 'string',
		})
	})

	it('records error codes from the response allOf, a component allOf and x-error-codes', () => {
		const createOrder = operation(document, 'createOrder')

		expect(createOrder.errorCodes).toEqual([
			'order.already_paid',
			'order.currency_unsupported',
			'order.invalid_total',
			'order.limit_reached',
		])
		expect(createOrder.extensions).toEqual({
			'x-can': 'guarded',
			'x-impact': 'write',
		})
	})

	it('marks a POST with an Idempotency-Key header idempotent, its plain string key the client`s to make', () => {
		const createOrder = operation(document, 'createOrder')

		expect(createOrder.idempotencyKey).toEqual({
			generated: true,
			parameter: 'idempotencyKey',
		})
		// Required in the document, optional in the call: the generated call always sends one.
		expect(createOrder.parameters).toMatchObject([
			{
				location: 'header',
				name: 'idempotencyKey',
				required: false,
				wireName: 'Idempotency-Key',
			},
		])
		expect(isIdempotentOperation(createOrder)).toBe(true)
		expect(
			isIdempotentOperation(operation(document, 'post_orders_order_id_cancel')),
		).toBe(false)
		expect(
			operation(document, 'post_orders_order_id_cancel').idempotencyKey,
		).toBeUndefined()
	})

	it('flattens Order and keeps readOnly, const, x-fallback, int64, decimal, map and deprecated', () => {
		const order = named(document, 'Order').schema
		const properties = propertiesOf(order)

		expect(
			order.kind === 'object' &&
				order.properties
					.filter((property) => property.readOnly)
					.map((property) => property.wireName),
		).toEqual([
			'created_at',
			'order_id',
		])
		expect(named(document, 'OrderKind').schema).toEqual({
			cases: [
				{
					name: 'order',
					value: 'order',
				},
			],
			kind: 'enum',
			values: [
				'order',
			],
			valueType: 'string',
		})
		expect(named(document, 'OrderStatus').schema).toMatchObject({
			fallback: 'draft',
		})
		expect(named(document, 'Priority').schema).toMatchObject({
			fallback: 1,
			valueType: 'integer',
		})
		expect(properties.sequence).toEqual({
			exclusiveMinimum: 0,
			format: 'int64',
			kind: 'integer',
		})
		expect(propertiesOf(named(document, 'Money').schema).amount).toEqual({
			format: 'decimal',
			kind: 'number',
		})
		expect(properties.metadata).toEqual({
			kind: 'map',
			values: {
				kind: 'string',
			},
		})
		expect(properties.legacy_reference).toEqual({
			deprecated: true,
			kind: 'string',
		})
		expect(properties.delivery_date).toEqual({
			format: 'date',
			kind: 'string',
			nullable: true,
		})
		expect(named(document, 'OrderConflict').schema).toEqual({
			kind: 'ref',
			name: 'Exception',
		})
	})

	it('reads the PATCH body with nullable optional fields, the multipart body and writeOnly', () => {
		const updateOrder = operation(document, 'updateOrder')

		expect(updateOrder.deprecated).toBe(true)
		expect(
			named(document, 'UpdateOrderBody').schema.kind === 'object' &&
				named(document, 'UpdateOrderBody').schema,
		).toMatchObject({
			properties: [
				{
					required: false,
					schema: {
						kind: 'string',
						maxLength: 500,
						nullable: true,
					},
					wireName: 'note',
				},
				{
					required: false,
					schema: {
						kind: 'string',
						nullable: true,
					},
					wireName: 'total',
				},
				{
					required: false,
					schema: {
						kind: 'ref',
						name: 'Priority',
						nullable: true,
					},
					wireName: 'priority',
				},
			],
		})
		expect(
			updateOrder.responses.find((response) => response.status === 'default'),
		).toEqual({
			contentType: 'application/problem+json',
			schema: {
				kind: 'ref',
				name: 'Exception',
			},
			status: 'default',
		})
		expect(operation(document, 'uploadAttachment').body).toMatchObject({
			contentType: 'multipart',
			required: true,
		})
		expect(
			propertiesOf(named(document, 'UploadAttachmentBody').schema).file,
		).toEqual({
			format: 'binary',
			kind: 'string',
		})

		const input = named(document, 'OrderInput').schema

		expect(
			input.kind === 'object' &&
				input.properties.find((property) => property.writeOnly)?.wireName,
		).toBe('card_token')
	})

	it('reads x-pagination, the 3.1 nullable query parameter, the dropped cookie and the operation without operationId', () => {
		const listOrders = operation(document, 'listOrders')

		expect(listOrders.pagination).toEqual({
			cursor: 'next_cursor',
			cursorParameter: 'nextCursor',
			items: 'data',
			itemsPath: [
				{
					kind: 'property',
					schema: 'ListOrdersResponse',
					wireName: 'data',
				},
			],
			mode: 'cursor',
			nextCursorPath: [
				{
					kind: 'property',
					schema: 'ListOrdersResponse',
					wireName: 'next_cursor',
				},
			],
		})
		expect(
			listOrders.parameters.map(
				(parameter) => `${parameter.location}:${parameter.wireName}`,
			),
		).toEqual([
			'query:status',
			'query:next_cursor',
		])
		expect(listOrders.parameters[1]?.schema).toEqual({
			kind: 'string',
			nullable: true,
		})
		expect(operation(document, 'post_orders_order_id_cancel')).toMatchObject({
			name: 'postOrdersOrderIdCancel',
			parameters: [
				{
					wireName: 'order_id',
				},
				{
					location: 'header',
					name: 'xRequestId',
					required: false,
				},
			],
		})
		expect(named(document, 'Payment').schema).toMatchObject({
			discriminator: {
				mapping: [
					{
						schema: 'CardPayment',
						value: 'CardPayment',
					},
					{
						schema: 'PixPayment',
						value: 'PixPayment',
					},
				],
				property: 'method',
			},
		})
		expect(operation(document, 'health').success).toEqual({
			contentType: 'text/plain',
			schema: {
				kind: 'string',
			},
			status: 200,
		})
	})
})
