import { describe, expect, it } from 'vitest'

import type { OpenApiDocument } from '@/input/load-input.js'
import { buildDocument } from '@/model/build-document.js'
import { MoldaModelError } from '@/model/errors.js'
import type { Filter } from '@/model/filter.js'
import type { MoldaDocument, NamedSchema, Operation } from '@/model/types.js'

function openapi(
	paths: Record<string, unknown>,
	schemas: Record<string, unknown> = {},
	version = '3.1.0',
): OpenApiDocument {
	return {
		components: {
			schemas,
		},
		info: {
			title: 'Test',
			version: '1.0.0',
		},
		openapi: version,
		paths,
	}
}

/** One GET returning `schema` as JSON. */
function returning(schema: unknown, operationId = 'getThing') {
	return {
		'/thing': {
			get: {
				operationId,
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
			},
		},
	}
}

/** A document with one GET per component returning it, so every component is reached. */
function usingEvery(
	schemas: Record<string, unknown>,
	version = '3.1.0',
	extraPaths: Record<string, unknown> = {},
): OpenApiDocument {
	const paths = Object.fromEntries(
		Object.keys(schemas).map((name, index) => [
			`/uses/${index}`,
			{
				get: {
					operationId: `use_${index}`,
					responses: {
						'200': {
							content: {
								'application/json': {
									schema: {
										$ref: `#/components/schemas/${name}`,
									},
								},
							},
							description: 'OK',
						},
					},
				},
			},
		]),
	)

	return openapi(
		{
			...paths,
			...extraPaths,
		},
		schemas,
		version,
	)
}

function named(document: MoldaDocument, name: string): NamedSchema {
	const found = document.schemas.find((schema) => schema.name === name)

	if (!found) {
		throw new Error(
			`No schema ${name}; the model has ${document.schemas.map((schema) => schema.name).join(', ')}`,
		)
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

function problemsOf(build: () => unknown): string[] {
	try {
		build()
	} catch (error) {
		expect(error).toBeInstanceOf(MoldaModelError)
		return (error as MoldaModelError).problems.map((problem) => problem.message)
	}

	throw new Error('Expected a MoldaModelError')
}

describe('names', () => {
	it('keeps a component name, PascalCased, and names inline objects and enums from where they sit', () => {
		const document = buildDocument(
			openapi(
				{
					'/dogs': {
						post: {
							operationId: 'create_dog',
							parameters: [
								{
									in: 'query',
									name: 'sort_order',
									schema: {
										enum: [
											'asc',
											'desc',
										],
										type: 'string',
									},
								},
							],
							requestBody: {
								content: {
									'application/json': {
										schema: {
											properties: {
												name: {
													type: 'string',
												},
											},
											type: 'object',
										},
									},
								},
							},
							responses: {
								'201': {
									content: {
										'application/json': {
											schema: {
												$ref: '#/components/schemas/dog_record',
											},
										},
									},
									description: 'Created',
								},
							},
						},
					},
				},
				{
					dog_record: {
						properties: {
							breed: {
								enum: [
									'labrador',
									'mutt',
								],
								type: 'string',
							},
							owner: {
								properties: {
									full_name: {
										type: 'string',
									},
								},
								type: 'object',
							},
						},
						type: 'object',
					},
				},
			),
		)

		expect(document.schemas.map((schema) => schema.name)).toEqual([
			'CreateDogBody',
			'CreateDogSortOrder',
			'DogRecord',
			'DogRecordBreed',
			'DogRecordOwner',
		])
		expect(named(document, 'DogRecord').schema).toEqual({
			kind: 'object',
			properties: [
				{
					name: 'breed',
					readOnly: false,
					required: false,
					schema: {
						kind: 'ref',
						name: 'DogRecordBreed',
					},
					wireName: 'breed',
					writeOnly: false,
				},
				{
					name: 'owner',
					readOnly: false,
					required: false,
					schema: {
						kind: 'ref',
						name: 'DogRecordOwner',
					},
					wireName: 'owner',
					writeOnly: false,
				},
			],
		})
		expect(
			named(document, 'DogRecordOwner').schema.kind === 'object' &&
				named(document, 'DogRecordOwner').schema,
		).toMatchObject({
			properties: [
				{
					name: 'fullName',
					wireName: 'full_name',
				},
			],
		})
		expect(operation(document, 'create_dog').name).toBe('createDog')
	})

	it('names the lowest 2xx body <Operation>Response and the others by status', () => {
		const inline = {
			properties: {
				id: {
					type: 'string',
				},
			},
			type: 'object',
		}
		const document = buildDocument(
			openapi({
				'/thing': {
					get: {
						operationId: 'getThing',
						responses: {
							'200': {
								content: {
									'application/json': {
										schema: inline,
									},
								},
								description: 'OK',
							},
							'404': {
								content: {
									'application/json': {
										schema: inline,
									},
								},
								description: 'Missing',
							},
							default: {
								content: {
									'application/json': {
										schema: inline,
									},
								},
								description: 'Error',
							},
						},
					},
				},
			}),
		)

		expect(document.schemas.map((schema) => schema.name)).toEqual([
			'GetThingResponse',
			'GetThingResponse404',
			'GetThingResponseDefault',
		])
		expect(
			operation(document, 'getThing').responses.map(
				(response) => response.status,
			),
		).toEqual([
			200,
			404,
			'default',
		])
		expect(operation(document, 'getThing').success?.status).toBe(200)
	})

	it('names an array item after the array, and a component array item <Name>Item', () => {
		const document = buildDocument(
			usingEvery(
				{
					Lines: {
						items: {
							properties: {
								sku: {
									type: 'string',
								},
							},
							type: 'object',
						},
						type: 'array',
					},
				},
				'3.1.0',
				returning({
					items: {
						properties: {
							id: {
								type: 'string',
							},
						},
						type: 'object',
					},
					type: 'array',
				}),
			),
		)

		expect(document.schemas.map((schema) => schema.name)).toEqual([
			'GetThingResponse',
			'Lines',
			'LinesItem',
		])
		expect(operation(document, 'getThing').success?.schema).toEqual({
			items: {
				kind: 'ref',
				name: 'GetThingResponse',
			},
			kind: 'array',
		})
	})

	it('derives the id from method and path when there is no operationId', () => {
		const document = buildDocument(
			openapi({
				'/orders/{order_id}:cancel': {
					post: {
						responses: {
							'204': {
								description: 'Cancelled',
							},
						},
					},
				},
			}),
		)

		expect(document.operations[0]).toMatchObject({
			id: 'post_orders_order_id_cancel',
			name: 'postOrdersOrderIdCancel',
			tag: 'default',
		})
		expect(document.tags).toEqual([
			{
				identifier: 'default',
				name: 'default',
				typeName: 'DefaultApi',
			},
		])
	})

	it('refuses two different schemas claiming one name, naming both places', () => {
		const messages = problemsOf(() =>
			buildDocument(
				usingEvery({
					Dog: {
						properties: {
							breed: {
								enum: [
									'labrador',
								],
								type: 'string',
							},
						},
						type: 'object',
					},
					DogBreed: {
						type: 'string',
					},
				}),
			),
		)

		expect(messages).toEqual([
			'Two different schemas are both named DogBreed: #/components/schemas/Dog/properties/breed and #/components/schemas/DogBreed; give one of them another name',
		])
	})

	it('accepts the same schema claiming one name twice, keeping one', () => {
		const breed = {
			enum: [
				'labrador',
			],
			type: 'string',
		}
		const document = buildDocument(
			usingEvery({
				Dog: {
					properties: {
						breed,
					},
					type: 'object',
				},
				DogBreed: breed,
			}),
		)

		expect(document.schemas.map((schema) => schema.name)).toEqual([
			'Dog',
			'DogBreed',
		])
	})

	it('refuses two operations with one id and two components with one name', () => {
		const paths = {
			'/a': {
				get: {
					operationId: 'same',
					responses: {},
				},
			},
			'/b': {
				get: {
					operationId: 'same',
					responses: {},
				},
			},
		}
		const messages = problemsOf(() =>
			buildDocument(
				usingEvery(
					{
						PetType: {
							type: 'integer',
						},
						pet_type: {
							type: 'string',
						},
					},
					'3.1.0',
					paths,
				),
			),
		)

		expect(messages).toEqual([
			'The component schemas "PetType" and "pet_type" both become the type PetType; rename one',
			'Two operations have the id same: #/paths/~1a/get and #/paths/~1b/get; give one another operationId',
		])
	})

	it('refuses two properties or parameters that become one identifier', () => {
		const messages = problemsOf(() =>
			buildDocument(
				openapi({
					'/thing': {
						get: {
							operationId: 'getThing',
							parameters: [
								{
									in: 'query',
									name: 'page_size',
									schema: {
										type: 'integer',
									},
								},
								{
									in: 'header',
									name: 'Page-Size',
									schema: {
										type: 'integer',
									},
								},
							],
							responses: {
								'200': {
									content: {
										'application/json': {
											schema: {
												properties: {
													birth_date: {
														type: 'string',
													},
													birthDate: {
														type: 'string',
													},
												},
												type: 'object',
											},
										},
									},
									description: 'OK',
								},
							},
						},
					},
				}),
			),
		)

		expect(messages).toEqual([
			'#/paths/~1thing/get has the parameters query "page_size" and header "Page-Size", which both become pageSize',
			'#/paths/~1thing/get/responses/200/content/application~1json/schema has the properties "birth_date" and "birthDate", which both become birthDate',
		])
	})
})

describe('allOf', () => {
	it('flattens an allOf of objects into one object, later members overriding', () => {
		const document = buildDocument(
			openapi(
				returning({
					$ref: '#/components/schemas/Order',
				}),
				{
					Audited: {
						properties: {
							created_at: {
								format: 'date-time',
								type: 'string',
							},
							note: {
								type: 'string',
							},
						},
						required: [
							'created_at',
						],
						type: 'object',
					},
					Order: {
						allOf: [
							{
								$ref: '#/components/schemas/Audited',
							},
							{
								properties: {
									note: {
										maxLength: 10,
										type: 'string',
									},
									order_id: {
										type: 'string',
									},
								},
								required: [
									'order_id',
								],
								type: 'object',
							},
						],
						description: 'An order',
					},
				},
			),
		)
		const order = named(document, 'Order')

		expect(order.description).toBe('An order')
		expect(order.schema).toEqual({
			kind: 'object',
			properties: [
				{
					name: 'createdAt',
					readOnly: false,
					required: true,
					schema: {
						format: 'date-time',
						kind: 'string',
					},
					wireName: 'created_at',
					writeOnly: false,
				},
				{
					name: 'note',
					readOnly: false,
					required: false,
					schema: {
						kind: 'string',
						maxLength: 10,
					},
					wireName: 'note',
					writeOnly: false,
				},
				{
					name: 'orderId',
					readOnly: false,
					required: true,
					schema: {
						kind: 'string',
					},
					wireName: 'order_id',
					writeOnly: false,
				},
			],
		})
	})

	it('reads a one-member allOf as that member, keeping the annotations around it', () => {
		const document = buildDocument(
			openapi(
				returning({
					properties: {
						owner: {
							allOf: [
								{
									$ref: '#/components/schemas/Person',
								},
							],
							description: 'Who owns it',
							nullable: true,
						},
					},
					type: 'object',
				}),
				{
					Person: {
						properties: {
							name: {
								type: 'string',
							},
						},
						type: 'object',
					},
				},
				'3.0.3',
			),
		)
		const response = named(document, 'GetThingResponse').schema

		expect(
			response.kind === 'object' && response.properties[0]?.schema,
		).toEqual({
			description: 'Who owns it',
			kind: 'ref',
			name: 'Person',
			nullable: true,
		})
	})

	it('leaves an Idempotency-Key header of another shape to the caller, the write still idempotent', () => {
		const header = (schema: Record<string, unknown>) =>
			buildDocument(
				openapi({
					'/messages': {
						post: {
							operationId: 'sendMessage',
							parameters: [
								{
									in: 'header',
									name: 'idempotency-key',
									required: true,
									schema,
								},
							],
							responses: {
								'204': {
									description: 'Sent',
								},
							},
						},
					},
				}),
			)
		const formatted = operation(
			header({
				format: 'uuid',
				type: 'string',
			}),
			'sendMessage',
		)

		expect(formatted.idempotencyKey).toEqual({
			generated: false,
			parameter: 'idempotencyKey',
		})
		expect(formatted.parameters[0]?.required).toBe(true)

		const plain = operation(
			header({
				type: 'string',
			}),
			'sendMessage',
		)

		expect(plain.idempotencyKey).toEqual({
			generated: true,
			parameter: 'idempotencyKey',
		})
		expect(plain.parameters[0]?.required).toBe(false)
	})

	it('reads an allOf narrowing code to an enum as the referenced schema and records the codes', () => {
		const document = buildDocument(
			openapi(
				{
					'/orders': {
						post: {
							operationId: 'createOrder',
							responses: {
								'201': {
									description: 'Created',
								},
								'409': {
									content: {
										'application/json': {
											schema: {
												$ref: '#/components/schemas/OrderConflict',
											},
										},
									},
									description: 'Conflict',
								},
								'422': {
									content: {
										'application/json': {
											schema: {
												allOf: [
													{
														$ref: '#/components/schemas/Exception',
													},
													{
														properties: {
															code: {
																enum: [
																	'order.total_invalid',
																	'order.currency_unsupported',
																],
																type: 'string',
															},
														},
														type: 'object',
													},
												],
											},
										},
									},
									description: 'Invalid',
								},
							},
							'x-error-codes': [
								'order.limit_reached',
							],
						},
					},
				},
				{
					Exception: {
						properties: {
							code: {
								type: 'string',
							},
							message: {
								type: 'string',
							},
						},
						required: [
							'code',
						],
						type: 'object',
					},
					OrderConflict: {
						allOf: [
							{
								$ref: '#/components/schemas/Exception',
							},
							{
								properties: {
									code: {
										const: 'order.already_paid',
									},
								},
							},
						],
					},
				},
			),
		)
		const createOrder = operation(document, 'createOrder')

		expect(createOrder.errorCodes).toEqual([
			'order.already_paid',
			'order.currency_unsupported',
			'order.limit_reached',
			'order.total_invalid',
		])
		expect(
			createOrder.responses.find((response) => response.status === 422)?.schema,
		).toEqual({
			kind: 'ref',
			name: 'Exception',
		})
		expect(named(document, 'OrderConflict').schema).toEqual({
			kind: 'ref',
			name: 'Exception',
		})
	})

	it('refuses to flatten an allOf mixing an object and a string', () => {
		const messages = problemsOf(() =>
			buildDocument(
				openapi(
					returning({
						allOf: [
							{
								properties: {
									id: {
										type: 'string',
									},
								},
								type: 'object',
							},
							{
								minLength: 1,
								type: 'string',
							},
						],
					}),
				),
			),
		)

		expect(messages).toEqual([
			'#/paths/~1thing/get/responses/200/content/application~1json/schema/allOf/1 is not an object, so its allOf cannot be flattened; Molda flattens allOf of objects only',
		])
	})
})

describe('nullability', () => {
	it('reads 3.0 nullable, 3.1 type arrays, null enums and null union branches alike', () => {
		const document = buildDocument(
			openapi(
				returning({
					properties: {
						enum_null: {
							enum: [
								'a',
								null,
							],
							type: [
								'string',
								'null',
							],
						},
						one_of_null: {
							oneOf: [
								{
									type: 'integer',
								},
								{
									type: 'null',
								},
							],
						},
						open_api_30: {
							nullable: true,
							type: 'string',
						},
						type_array: {
							format: 'date',
							type: [
								'string',
								'null',
							],
						},
					},
					type: 'object',
				}),
			),
		)
		const response = named(document, 'GetThingResponse').schema
		const schemas =
			response.kind === 'object'
				? Object.fromEntries(
						response.properties.map((property) => [
							property.wireName,
							property.schema,
						]),
					)
				: {}

		expect(schemas).toEqual({
			enum_null: {
				kind: 'ref',
				name: 'GetThingResponseEnumNull',
				nullable: true,
			},
			one_of_null: {
				format: 'int64',
				kind: 'integer',
				nullable: true,
			},
			open_api_30: {
				kind: 'string',
				nullable: true,
			},
			type_array: {
				format: 'date',
				kind: 'string',
				nullable: true,
			},
		})
		expect(named(document, 'GetThingResponseEnumNull').schema).toEqual({
			cases: [
				{
					name: 'a',
					value: 'a',
				},
			],
			kind: 'enum',
			values: [
				'a',
			],
			valueType: 'string',
		})
	})

	it('turns a type array of two types into a union', () => {
		const document = buildDocument(
			openapi({
				'/thing': {
					get: {
						operationId: 'getThing',
						parameters: [
							{
								in: 'query',
								name: 'limit',
								schema: {
									type: [
										'number',
										'string',
									],
								},
							},
						],
						responses: {},
					},
				},
			}),
		)

		expect(named(document, 'GetThingLimit').schema).toEqual({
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
})

describe('scalars and enums', () => {
	it('maps formats, bounds and 3.0 boolean exclusive bounds', () => {
		const document = buildDocument(
			openapi(
				returning({
					properties: {
						amount: {
							format: 'decimal',
							type: 'number',
						},
						count: {
							format: 'int32',
							maximum: 10,
							minimum: 0,
							multipleOf: 2,
							type: 'integer',
						},
						file: {
							format: 'binary',
							type: 'string',
						},
						id: {
							format: 'uuid',
							type: 'string',
						},
						password: {
							format: 'password',
							type: 'string',
						},
						size: {
							type: 'integer',
						},
						weight: {
							exclusiveMinimum: true,
							minimum: 0,
							type: 'number',
						},
					},
					type: 'object',
				}),
				{},
				'3.0.3',
			),
		)
		const response = named(document, 'GetThingResponse').schema
		const schemas =
			response.kind === 'object'
				? Object.fromEntries(
						response.properties.map((property) => [
							property.wireName,
							property.schema,
						]),
					)
				: {}

		expect(schemas).toEqual({
			amount: {
				format: 'decimal',
				kind: 'number',
			},
			count: {
				format: 'int32',
				kind: 'integer',
				maximum: 10,
				minimum: 0,
				multipleOf: 2,
			},
			file: {
				format: 'binary',
				kind: 'string',
			},
			id: {
				format: 'uuid',
				kind: 'string',
			},
			password: {
				kind: 'string',
			},
			size: {
				format: 'int64',
				kind: 'integer',
			},
			weight: {
				exclusiveMinimum: 0,
				format: 'double',
				kind: 'number',
			},
		})
	})

	it('turns const into a one-value enum and reads x-fallback', () => {
		const document = buildDocument(
			usingEvery({
				Kind: {
					const: 'order',
				},
				Priority: {
					enum: [
						1,
						2,
						3,
					],
					type: 'integer',
					'x-fallback': 1,
				},
				Status: {
					enum: [
						'draft',
						'placed',
					],
					type: 'string',
					'x-fallback': 'draft',
				},
			}),
		)

		expect(named(document, 'Kind').schema).toEqual({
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
		expect(named(document, 'Priority').schema).toEqual({
			cases: [
				{
					name: 'value1',
					value: 1,
				},
				{
					name: 'value2',
					value: 2,
				},
				{
					name: 'value3',
					value: 3,
				},
			],
			fallback: 1,
			kind: 'enum',
			values: [
				1,
				2,
				3,
			],
			valueType: 'integer',
		})
		expect(named(document, 'Status').schema).toMatchObject({
			fallback: 'draft',
		})
	})

	it('refuses an x-fallback that is not one of the values', () => {
		const messages = problemsOf(() =>
			buildDocument(
				usingEvery({
					Status: {
						enum: [
							'draft',
						],
						type: 'string',
						'x-fallback': 'lost',
					},
				}),
			),
		)

		expect(messages).toEqual([
			'#/components/schemas/Status has x-fallback "lost", which is not one of its values',
		])
	})

	it('reads additionalProperties as a map and a free-form object as a map of unknown', () => {
		const document = buildDocument(
			usingEvery({
				Free: {
					type: 'object',
				},
				Labels: {
					additionalProperties: {
						type: 'string',
					},
					type: 'object',
				},
				Sealed: {
					additionalProperties: false,
					type: 'object',
				},
			}),
		)

		expect(named(document, 'Labels').schema).toEqual({
			kind: 'map',
			values: {
				kind: 'string',
			},
		})
		expect(named(document, 'Free').schema).toEqual({
			kind: 'map',
			values: {
				kind: 'unknown',
			},
		})
		expect(named(document, 'Sealed').schema).toEqual({
			kind: 'object',
			properties: [],
		})
	})

	it('keeps readOnly, writeOnly, deprecated, default and description', () => {
		const document = buildDocument(
			usingEvery({
				Account: {
					properties: {
						id: {
							readOnly: true,
							type: 'string',
						},
						legacy: {
							deprecated: true,
							description: 'Old field',
							type: 'string',
						},
						password: {
							type: 'string',
							writeOnly: true,
						},
						role: {
							default: 'member',
							type: 'string',
						},
					},
					required: [
						'id',
					],
					type: 'object',
				},
			}),
		)
		const account = named(document, 'Account').schema

		expect(account.kind === 'object' && account.properties).toEqual([
			{
				name: 'id',
				readOnly: true,
				required: true,
				schema: {
					kind: 'string',
				},
				wireName: 'id',
				writeOnly: false,
			},
			{
				name: 'legacy',
				readOnly: false,
				required: false,
				schema: {
					deprecated: true,
					description: 'Old field',
					kind: 'string',
				},
				wireName: 'legacy',
				writeOnly: false,
			},
			{
				name: 'password',
				readOnly: false,
				required: false,
				schema: {
					kind: 'string',
				},
				wireName: 'password',
				writeOnly: true,
			},
			{
				name: 'role',
				readOnly: false,
				required: false,
				schema: {
					default: 'member',
					kind: 'string',
				},
				wireName: 'role',
				writeOnly: false,
			},
		])
	})
})

describe('unions', () => {
	it('keeps an explicit discriminator mapping and derives an implicit one from the refs', () => {
		const variants = [
			{
				$ref: '#/components/schemas/Cat',
			},
			{
				$ref: '#/components/schemas/Dog',
			},
		]
		const animal = {
			properties: {
				kind: {
					type: 'string',
				},
			},
			type: 'object',
		}
		const document = buildDocument(
			usingEvery({
				Cat: animal,
				Dog: animal,
				Explicit: {
					discriminator: {
						mapping: {
							cat: '#/components/schemas/Cat',
							dog: 'Dog',
						},
						propertyName: 'kind',
					},
					oneOf: variants,
				},
				Implicit: {
					discriminator: {
						propertyName: 'kind',
					},
					oneOf: variants,
				},
			}),
		)

		expect(named(document, 'Explicit').schema).toEqual({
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
				property: 'kind',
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
		expect(named(document, 'Implicit').schema).toMatchObject({
			discriminator: {
				mapping: [
					{
						schema: 'Cat',
						value: 'Cat',
					},
					{
						schema: 'Dog',
						value: 'Dog',
					},
				],
			},
		})
	})

	it('names inline union variants <Union>Variant<N>', () => {
		const document = buildDocument(
			openapi(
				returning({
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
								cursor: {
									type: 'string',
								},
							},
							type: 'object',
						},
					],
				}),
			),
		)

		expect(document.schemas.map((schema) => schema.name)).toEqual([
			'GetThingResponse',
			'GetThingResponseVariant1',
			'GetThingResponseVariant2',
		])
	})

	it('warns once about an inline variant no discriminator value selects, and builds it', () => {
		const warnings: string[] = []
		const document = buildDocument(
			openapi(
				returning({
					discriminator: {
						propertyName: 'kind',
					},
					oneOf: [
						{
							properties: {
								kind: {
									const: 'page',
								},
							},
							type: 'object',
						},
						{
							properties: {
								kind: {
									type: 'string',
								},
							},
							type: 'object',
						},
					],
				}),
			),
			{
				warn: (message) => warnings.push(message),
			},
		)

		expect(warnings).toEqual([
			expect.stringContaining(
				'the inline variant GetThingResponseVariant2 declares no const or enum for the discriminator "kind", so no value selects it',
			),
		])
		const union = named(document, 'GetThingResponse').schema

		expect(union.kind === 'union' && union.discriminator?.mapping).toEqual([
			{
				schema: 'GetThingResponseVariant1',
				value: 'page',
			},
		])
	})

	it('does not warn when every inline variant declares its value', () => {
		const warnings: string[] = []

		buildDocument(
			openapi(
				returning({
					discriminator: {
						propertyName: 'kind',
					},
					oneOf: [
						{
							properties: {
								kind: {
									enum: [
										'page',
										'pages',
									],
									type: 'string',
								},
							},
							type: 'object',
						},
					],
				}),
			),
			{
				warn: (message) => warnings.push(message),
			},
		)

		expect(warnings).toEqual([])
	})
})

describe('operations', () => {
	it('merges path-level parameters, drops cookies and requires path parameters', () => {
		const document = buildDocument(
			openapi({
				'/orders/{order_id}': {
					get: {
						operationId: 'getOrder',
						parameters: [
							{
								description: 'Overrides the path-level one',
								in: 'path',
								name: 'order_id',
								schema: {
									format: 'uuid',
									type: 'string',
								},
							},
							{
								in: 'cookie',
								name: 'session',
								schema: {
									type: 'string',
								},
							},
							{
								in: 'header',
								name: 'X-Request-Id',
								required: true,
								schema: {
									type: 'string',
								},
							},
						],
						responses: {},
					},
					parameters: [
						{
							in: 'path',
							name: 'order_id',
							schema: {
								type: 'string',
							},
						},
					],
				},
			}),
		)

		expect(operation(document, 'getOrder').parameters).toEqual([
			{
				location: 'path',
				name: 'orderId',
				required: true,
				schema: {
					description: 'Overrides the path-level one',
					format: 'uuid',
					kind: 'string',
				},
				wireName: 'order_id',
			},
			{
				location: 'header',
				name: 'xRequestId',
				required: true,
				schema: {
					kind: 'string',
				},
				wireName: 'X-Request-Id',
			},
		])
	})

	it('picks the body content type: JSON, then multipart, then form, then raw bytes', () => {
		const body = (content: Record<string, unknown>) => ({
			requestBody: {
				content,
				required: true,
			},
			responses: {},
		})
		const document = buildDocument(
			openapi({
				'/binary': {
					post: {
						operationId: 'sendBytes',
						...body({
							'application/octet-stream': {
								schema: {
									format: 'binary',
									type: 'string',
								},
							},
						}),
					},
				},
				'/form': {
					post: {
						operationId: 'sendForm',
						...body({
							'application/x-www-form-urlencoded': {
								schema: {
									properties: {
										name: {
											type: 'string',
										},
									},
									type: 'object',
								},
							},
							'application/xml': {
								schema: {
									type: 'object',
								},
							},
						}),
					},
				},
				'/json': {
					post: {
						operationId: 'sendJson',
						...body({
							'application/merge-patch+json': {
								schema: {
									type: 'object',
								},
							},
							'multipart/form-data': {
								schema: {
									type: 'object',
								},
							},
						}),
					},
				},
				'/multipart': {
					post: {
						operationId: 'sendMultipart',
						...body({
							'multipart/form-data': {
								schema: {
									properties: {
										file: {
											format: 'binary',
											type: 'string',
										},
									},
									required: [
										'file',
									],
									type: 'object',
								},
							},
						}),
					},
				},
			}),
		)
		const bodies = Object.fromEntries(
			document.operations.map((candidate) => [
				candidate.id,
				candidate.body && {
					contentType: candidate.body.contentType,
					mediaType: candidate.body.mediaType,
					required: candidate.body.required,
				},
			]),
		)

		expect(bodies).toEqual({
			sendBytes: {
				contentType: 'binary',
				mediaType: 'application/octet-stream',
				required: true,
			},
			sendForm: {
				contentType: 'form',
				mediaType: 'application/x-www-form-urlencoded',
				required: true,
			},
			sendJson: {
				contentType: 'json',
				mediaType: 'application/merge-patch+json',
				required: true,
			},
			sendMultipart: {
				contentType: 'multipart',
				mediaType: 'multipart/form-data',
				required: true,
			},
		})
		expect(named(document, 'SendMultipartBody').schema).toMatchObject({
			kind: 'object',
			properties: [
				{
					required: true,
					schema: {
						format: 'binary',
						kind: 'string',
					},
					wireName: 'file',
				},
			],
		})
	})

	it('reads x-pagination, keeps every other x-* as extensions, and refuses a malformed x-pagination', () => {
		const document = buildDocument(
			openapi({
				'/orders': {
					get: {
						operationId: 'listOrders',
						parameters: [
							{
								in: 'query',
								name: 'next_cursor',
								schema: {
									type: 'string',
								},
							},
						],
						responses: {
							'200': {
								content: {
									'application/json': {
										schema: {
											properties: {
												data: {
													items: {
														type: 'string',
													},
													type: 'array',
												},
												next_cursor: {
													type: [
														'string',
														'null',
													],
												},
											},
											required: [
												'data',
											],
											type: 'object',
										},
									},
								},
								description: 'One page',
							},
						},
						'x-can': 'guarded',
						'x-impact': 'read',
						'x-pagination': {
							cursor: 'next_cursor',
							items: 'data',
							mode: 'cursor',
						},
					},
				},
			}),
		)

		expect(operation(document, 'listOrders')).toMatchObject({
			extensions: {
				'x-can': 'guarded',
				'x-impact': 'read',
			},
			pagination: {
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
			},
		})
		expect(Object.keys(operation(document, 'listOrders').extensions)).toEqual([
			'x-can',
			'x-impact',
		])

		const messages = problemsOf(() =>
			buildDocument(
				openapi({
					'/orders': {
						get: {
							operationId: 'listOrders',
							responses: {},
							'x-error-codes': 'order.missing',
							'x-pagination': {
								mode: 'offset',
							},
						},
					},
				}),
			),
		)

		expect(messages).toEqual([
			'#/paths/~1orders/get/x-error-codes must be a list of catalogue codes (strings)',
			"#/paths/~1orders/get/x-pagination must be { mode: 'cursor', items: <property>, cursor: <property> }",
		])
	})

	it('finds a cursor x-pagination names inside the cursor variant of a meta union, as the nestjs contract writes it', () => {
		const document = buildDocument(
			openapi({
				'/roles': {
					get: {
						operationId: 'listRoles',
						parameters: [
							{
								in: 'query',
								name: 'next_cursor',
								schema: {
									type: 'string',
								},
							},
						],
						responses: {
							'200': {
								content: {
									'application/json': {
										schema: {
											properties: {
												data: {
													items: {
														type: 'string',
													},
													type: 'array',
												},
												meta: {
													oneOf: [
														{
															properties: {
																page: {
																	type: 'number',
																},
															},
															required: [
																'page',
															],
															type: 'object',
														},
														{
															properties: {
																next_cursor: {
																	nullable: true,
																	type: 'string',
																},
															},
															required: [
																'next_cursor',
															],
															type: 'object',
														},
													],
												},
											},
											required: [
												'data',
												'meta',
											],
											type: 'object',
										},
									},
								},
								description: 'One page',
							},
						},
						'x-pagination': {
							cursor: 'next_cursor',
							items: 'data',
							mode: 'cursor',
						},
					},
				},
			}),
		)

		expect(operation(document, 'listRoles').pagination?.nextCursorPath).toEqual(
			[
				{
					kind: 'property',
					schema: 'ListRolesResponse',
					wireName: 'meta',
				},
				{
					kind: 'variant',
					schema: 'ListRolesResponseMeta',
					variant: 'variant2',
				},
				{
					kind: 'property',
					schema: 'ListRolesResponseMetaVariant2',
					wireName: 'next_cursor',
				},
			],
		)
	})

	it('refuses an x-pagination whose cursor parameter, items, page or next cursor the operation lacks', () => {
		const page = (properties: Record<string, unknown>) => ({
			'200': {
				content: {
					'application/json': {
						schema: {
							properties,
							type: 'object',
						},
					},
				},
				description: 'One page',
			},
		})
		const cursorParameter = [
			{
				in: 'query',
				name: 'next_cursor',
				schema: {
					type: 'string',
				},
			},
		]
		const pagination = {
			cursor: 'next_cursor',
			items: 'data',
			mode: 'cursor',
		}
		const messages = problemsOf(() =>
			buildDocument(
				openapi({
					'/a': {
						get: {
							operationId: 'noParameter',
							responses: page({
								data: {
									items: {
										type: 'string',
									},
									type: 'array',
								},
								next_cursor: {
									type: 'string',
								},
							}),
							'x-pagination': pagination,
						},
					},
					'/b': {
						get: {
							operationId: 'noItems',
							parameters: cursorParameter,
							responses: page({
								next_cursor: {
									type: 'string',
								},
							}),
							'x-pagination': pagination,
						},
					},
					'/c': {
						get: {
							operationId: 'nullablePage',
							parameters: cursorParameter,
							responses: {
								'200': {
									content: {
										'application/json': {
											schema: {
												nullable: true,
												properties: {
													data: {
														items: {
															type: 'string',
														},
														type: 'array',
													},
													next_cursor: {
														type: 'string',
													},
												},
												type: 'object',
											},
										},
									},
									description: 'One page, or nothing',
								},
							},
							'x-pagination': pagination,
						},
					},
					'/d': {
						get: {
							operationId: 'noNextCursor',
							parameters: cursorParameter,
							responses: page({
								data: {
									items: {
										type: 'string',
									},
									type: 'array',
								},
							}),
							'x-pagination': pagination,
						},
					},
				}),
			),
		)

		expect(messages).toEqual([
			'#/paths/~1a/get/x-pagination: x-pagination sends the cursor as the optional query parameter next_cursor, which the operation does not take',
			"#/paths/~1b/get/x-pagination: x-pagination's items data must be a list property of the success body",
			'#/paths/~1c/get/x-pagination: x-pagination needs a success body that is an object, never null',
			"#/paths/~1d/get/x-pagination: x-pagination's cursor next_cursor is not a property of the success body, nor of one of its properties",
		])
	})

	it('sorts operations by tag then id, and tags by name with their descriptions', () => {
		const empty = {
			responses: {},
		}
		const document = buildDocument({
			...openapi({
				'/a': {
					get: {
						...empty,
						operationId: 'zeta',
						tags: [
							'Pet',
						],
					},
					post: {
						...empty,
						operationId: 'alpha',
						tags: [
							'Store',
						],
					},
				},
				'/b': {
					get: {
						...empty,
						operationId: 'beta',
						tags: [
							'Pet',
							'Store',
						],
					},
				},
			}),
			tags: [
				{
					description: 'Pets',
					name: 'Pet',
				},
			],
		})

		expect(
			document.operations.map(
				(candidate) => `${candidate.tag}.${candidate.id}`,
			),
		).toEqual([
			'Pet.beta',
			'Pet.zeta',
			'Store.alpha',
		])
		expect(document.tags).toEqual([
			{
				description: 'Pets',
				identifier: 'pet',
				name: 'Pet',
				typeName: 'PetApi',
			},
			{
				identifier: 'store',
				name: 'Store',
				typeName: 'StoreApi',
			},
		])
	})

	it('ignores methods the model does not carry', () => {
		const document = buildDocument(
			openapi({
				'/thing': {
					head: {
						responses: {},
					},
					options: {
						responses: {},
					},
				},
			}),
		)

		expect(document.operations).toEqual([])
	})
})

describe('filter', () => {
	const paths = {
		'/admin/users': {
			delete: {
				operationId: 'deleteUser',
				responses: {
					'204': {
						description: 'Gone',
					},
				},
				tags: [
					'Admin',
				],
			},
		},
		'/pets': {
			get: {
				operationId: 'listPets',
				responses: {
					'200': {
						content: {
							'application/json': {
								schema: {
									items: {
										$ref: '#/components/schemas/Pet',
									},
									type: 'array',
								},
							},
						},
						description: 'OK',
					},
				},
				tags: [
					'Pet',
				],
			},
		},
	}
	const schemas = {
		Owner: {
			properties: {
				name: {
					type: 'string',
				},
			},
			type: 'object',
		},
		Pet: {
			properties: {
				owner: {
					$ref: '#/components/schemas/Owner',
				},
			},
			type: 'object',
		},
		Unused: {
			type: 'string',
		},
	}

	function filtered(filter: Filter) {
		return buildDocument(openapi(paths, schemas), {
			filter,
		})
	}

	it('drops a component no operation reaches, with or without a filter', () => {
		const document = buildDocument(openapi(paths, schemas))

		expect(document.schemas.map((schema) => schema.name)).toEqual([
			'Owner',
			'Pet',
		])
	})

	it('includes by tag and drops the schemas no remaining operation reaches', () => {
		const document = filtered({
			include: {
				tags: [
					'Pet',
				],
			},
		})

		expect(document.operations.map((candidate) => candidate.id)).toEqual([
			'listPets',
		])
		expect(document.schemas.map((schema) => schema.name)).toEqual([
			'Owner',
			'Pet',
		])
	})

	it('excludes by operationId, path and method', () => {
		expect(
			filtered({
				exclude: {
					operationIds: [
						'listPets',
					],
				},
			}).operations.map((candidate) => candidate.id),
		).toEqual([
			'deleteUser',
		])
		expect(
			filtered({
				exclude: {
					paths: [
						/^\/admin\//,
					],
				},
			}).schemas.map((schema) => schema.name),
		).toEqual([
			'Owner',
			'Pet',
		])
		expect(
			filtered({
				include: {
					methods: [
						'delete',
					],
				},
			}).schemas,
		).toEqual([])
	})

	it('applies before naming, so a filtered-out operation cannot collide', () => {
		const document = buildDocument(
			openapi({
				'/a': {
					get: {
						operationId: 'same',
						responses: {},
					},
				},
				'/b': {
					get: {
						operationId: 'same',
						responses: {},
						tags: [
							'Hidden',
						],
					},
				},
			}),
			{
				filter: {
					exclude: {
						tags: [
							'Hidden',
						],
					},
				},
			},
		)

		expect(document.operations).toHaveLength(1)
	})
})

describe('determinism', () => {
	it('builds the same model from documents that differ only in key order', () => {
		const first = buildDocument(
			openapi(
				{
					'/a': {
						get: {
							operationId: 'getA',
							responses: {},
						},
					},
					'/b': {
						get: {
							operationId: 'getB',
							responses: {},
						},
					},
				},
				{
					Alpha: {
						type: 'string',
					},
					Beta: {
						type: 'string',
					},
				},
			),
		)
		const second = buildDocument(
			openapi(
				{
					'/a': {
						get: {
							operationId: 'getA',
							responses: {},
						},
					},
					'/b': {
						get: {
							operationId: 'getB',
							responses: {},
						},
					},
				},
				{
					Alpha: {
						type: 'string',
					},
					Beta: {
						type: 'string',
					},
				},
			),
		)

		expect(JSON.stringify(second)).toBe(JSON.stringify(first))
	})
})

describe('regressions found in review', () => {
	it('refuses components that only reference each other', () => {
		const messages = problemsOf(() =>
			buildDocument(
				usingEvery({
					First: {
						$ref: '#/components/schemas/Second',
					},
					Second: {
						$ref: '#/components/schemas/First',
					},
				}),
			),
		)

		expect(messages).toEqual([
			'The schemas First → Second → First only reference each other and define no type',
		])
	})

	it('flattens an allOf that narrows a property other than code, or requires more', () => {
		const pet = {
			properties: {
				code: {
					type: 'string',
				},
				kind: {
					type: 'string',
				},
				message: {
					type: 'string',
				},
			},
			type: 'object',
		}
		const document = buildDocument(
			usingEvery({
				Dog: {
					allOf: [
						{
							$ref: '#/components/schemas/Pet',
						},
						{
							properties: {
								kind: {
									enum: [
										'dog',
									],
								},
							},
						},
					],
				},
				Pet: pet,
				Strict: {
					allOf: [
						{
							$ref: '#/components/schemas/Pet',
						},
						{
							properties: {
								code: {
									enum: [
										'x',
									],
								},
							},
							required: [
								'message',
							],
						},
					],
				},
			}),
		)

		expect(named(document, 'Dog').schema.kind).toBe('object')
		expect(named(document, 'DogKind').schema).toMatchObject({
			values: [
				'dog',
			],
		})

		const strict = named(document, 'Strict').schema

		expect(
			strict.kind === 'object' &&
				strict.properties.find((property) => property.wireName === 'message')
					?.required,
		).toBe(true)
	})

	it('adds the implicit mapping for variants a partial explicit mapping leaves out', () => {
		const animal = {
			properties: {
				kind: {
					type: 'string',
				},
			},
			type: 'object',
		}
		const document = buildDocument(
			usingEvery({
				Animal: {
					discriminator: {
						mapping: {
							doggo: '#/components/schemas/Dog',
						},
						propertyName: 'kind',
					},
					oneOf: [
						{
							$ref: '#/components/schemas/Dog',
						},
						{
							$ref: '#/components/schemas/Cat',
						},
					],
				},
				Cat: animal,
				Dog: animal,
			}),
		)

		expect(named(document, 'Animal').schema).toMatchObject({
			discriminator: {
				mapping: [
					{
						schema: 'Dog',
						value: 'doggo',
					},
					{
						schema: 'Cat',
						value: 'Cat',
					},
				],
			},
		})
	})

	it('decodes percent-encoded pointers and ignores inherited object keys', () => {
		const document = buildDocument(
			openapi(
				returning({
					$ref: '#/components/schemas/My%20Pet',
				}),
				{
					'My Pet': {
						type: 'string',
					},
				},
			),
		)

		expect(document.schemas.map((schema) => schema.name)).toEqual([
			'MyPet',
		])
		expect(
			problemsOf(() =>
				buildDocument(
					openapi(
						returning({
							$ref: '#/components/schemas/constructor',
						}),
					),
				),
			),
		).toEqual([
			'#/paths/~1thing/get/responses/200/content/application~1json/schema references #/components/schemas/constructor, which does not exist',
		])
	})

	it('reads readOnly from the component a property references', () => {
		const document = buildDocument(
			usingEvery({
				Account: {
					properties: {
						id: {
							$ref: '#/components/schemas/Identifier',
						},
					},
					type: 'object',
				},
				Identifier: {
					readOnly: true,
					type: 'string',
				},
			}),
		)
		const account = named(document, 'Account').schema

		expect(account.kind === 'object' && account.properties[0]?.readOnly).toBe(
			true,
		)
	})
})

describe('derived names', () => {
	it('names the facade from the title, the tag APIs and the error-code enum', () => {
		const document = buildDocument({
			...openapi({
				'/orders': {
					post: {
						operationId: 'create_order',
						responses: {
							'422': {
								description: 'Invalid',
								'x-error-codes': [
									'order.invalid_total',
									'unknown',
								],
							},
						},
						tags: [
							'user-orders',
						],
					},
				},
			}),
			info: {
				title: 'Acme · console',
				version: '1.0.0',
			},
		})

		expect(document.facadeName).toBe('AcmeConsoleApi')
		expect(document.tags[0]?.typeName).toBe('UserOrdersApi')
		expect(operation(document, 'create_order').errorCodeType).toEqual({
			cases: [
				{
					name: 'orderInvalidTotal',
					value: 'order.invalid_total',
				},
				{
					name: 'unknownValue',
					value: 'unknown',
				},
			],
			labelNamespace: 'userOrders',
			name: 'CreateOrderErrorCode',
		})
	})

	it('lists every documented 2xx as a success status, never a 3xx', () => {
		const answer = {
			description: 'OK',
		}
		const document = buildDocument(
			openapi({
				'/thing': {
					get: {
						operationId: 'getThing',
						responses: {
							'200': answer,
							'202': answer,
							'304': answer,
							'404': answer,
						},
					},
				},
			}),
		)

		expect(operation(document, 'getThing').successStatuses).toEqual([
			200,
			202,
		])
		expect(operation(document, 'getThing').success?.status).toBe(200)
	})

	it('marks the request shape of a sent schema with readOnly properties', () => {
		const document = buildDocument(
			openapi(
				{
					'/accounts': {
						post: {
							operationId: 'createAccount',
							requestBody: {
								content: {
									'application/json': {
										schema: {
											$ref: '#/components/schemas/Account',
										},
									},
								},
							},
							responses: {},
						},
					},
				},
				{
					Account: {
						properties: {
							id: {
								readOnly: true,
								type: 'string',
							},
						},
						type: 'object',
					},
				},
			),
		)

		expect(named(document, 'Account').requestName).toBe('AccountRequest')
	})

	it('marks every schema a request body reaches, and no other', () => {
		const document = buildDocument(
			openapi(
				{
					'/notes': {
						post: {
							operationId: 'createNote',
							requestBody: {
								content: {
									'application/json': {
										schema: {
											$ref: '#/components/schemas/Note',
										},
									},
								},
							},
							responses: {
								'200': {
									content: {
										'application/json': {
											schema: {
												$ref: '#/components/schemas/Receipt',
											},
										},
									},
									description: 'ok',
								},
							},
						},
					},
				},
				{
					Audit: {
						properties: {
							at: {
								type: 'string',
							},
						},
						type: 'object',
					},
					Author: {
						properties: {
							name: {
								type: 'string',
							},
						},
						type: 'object',
					},
					Note: {
						properties: {
							audit: {
								$ref: '#/components/schemas/Audit',
								readOnly: true,
							},
							author: {
								$ref: '#/components/schemas/Author',
							},
						},
						type: 'object',
					},
					Receipt: {
						properties: {
							id: {
								type: 'string',
							},
						},
						type: 'object',
					},
				},
			),
		)

		expect(
			document.schemas.map((schema) => [
				schema.name,
				schema.reachedByRequest ?? false,
			]),
		).toEqual([
			[
				'Audit',
				false,
			],
			[
				'Author',
				true,
			],
			[
				'Note',
				true,
			],
			[
				'Receipt',
				false,
			],
		])
	})

	it('refuses a request shape named like a schema the document has', () => {
		expect(
			problemsOf(() =>
				buildDocument(
					openapi(
						{
							'/accounts': {
								post: {
									operationId: 'createAccount',
									requestBody: {
										content: {
											'application/json': {
												schema: {
													$ref: '#/components/schemas/Account',
												},
											},
										},
									},
									responses: {
										'200': {
											content: {
												'application/json': {
													schema: {
														$ref: '#/components/schemas/AccountRequest',
													},
												},
											},
											description: 'OK',
										},
									},
								},
							},
						},
						{
							Account: {
								properties: {
									id: {
										readOnly: true,
										type: 'string',
									},
								},
								type: 'object',
							},
							AccountRequest: {
								type: 'string',
							},
						},
					),
				),
			),
		).toEqual([
			'the schema AccountRequest and the request shape of Account would both be the type AccountRequest; rename one of them',
		])
	})

	it('keeps format decimal on a string', () => {
		const document = buildDocument(
			openapi(
				returning({
					format: 'decimal',
					type: 'string',
				}),
			),
		)

		expect(operation(document, 'getThing').success?.schema).toEqual({
			format: 'decimal',
			kind: 'string',
		})
	})

	it('maps an inline variant of a discriminated union by its own const or enum', () => {
		const document = buildDocument(
			openapi(
				returning({
					discriminator: {
						propertyName: 'mode',
					},
					oneOf: [
						{
							properties: {
								mode: {
									const: 'page',
								},
							},
							type: 'object',
						},
						{
							properties: {
								mode: {
									enum: [
										'cursor',
										'keyset',
									],
									type: 'string',
								},
							},
							type: 'object',
						},
						{
							$ref: '#/components/schemas/Offset',
						},
					],
				}),
				{
					Offset: {
						properties: {
							mode: {
								type: 'string',
							},
						},
						type: 'object',
					},
				},
			),
		)

		expect(named(document, 'GetThingResponse').schema).toMatchObject({
			discriminator: {
				mapping: [
					{
						schema: 'Offset',
						value: 'Offset',
					},
					{
						schema: 'GetThingResponseVariant1',
						value: 'page',
					},
					{
						schema: 'GetThingResponseVariant2',
						value: 'cursor',
					},
					{
						schema: 'GetThingResponseVariant2',
						value: 'keyset',
					},
				],
				property: 'mode',
			},
		})
	})
})

describe('broken references', () => {
	const at =
		'#/paths/~1thing/get/responses/200/content/application~1json/schema'

	it.each([
		[
			'a file that was not bundled',
			{
				$ref: 'pets.yaml#/Pet',
			},
			{},
			[
				`${at} points at pets.yaml#/Pet, which was not bundled; Molda resolves only references it can read`,
			],
		],
		[
			'a pointer to nothing',
			{
				$ref: '#/definitions/Pet',
			},
			{},
			[
				`${at} points at #/definitions/Pet, which does not exist`,
			],
		],
		[
			'a pointer that goes on past a plain value',
			{
				$ref: '#/info/title/first',
			},
			{},
			[
				`${at} points at #/info/title/first, which does not exist`,
			],
		],
		[
			'a pointer whose percent-encoding is malformed',
			{
				$ref: '#/components/schemas/100%',
			},
			{},
			[
				`${at} references #/components/schemas/100%, which does not exist`,
			],
		],
		[
			'a pointer that is not a component reaching itself',
			{
				$ref: '#/components/schemas/Node/properties/child',
			},
			{
				Node: {
					properties: {
						child: {
							items: {
								$ref: '#/components/schemas/Node/properties/child',
							},
							type: 'array',
						},
					},
					type: 'object',
				},
			},
			[
				'#/components/schemas/Node/properties/child/items reaches #/components/schemas/Node/properties/child again through $refs that are not components; move the schema to #/components/schemas',
			],
		],
		[
			'an allOf that contains itself',
			{
				$ref: '#/components/schemas/Loop',
			},
			{
				Loop: {
					allOf: [
						{
							$ref: '#/components/schemas/Loop',
						},
						{
							properties: {
								id: {
									type: 'string',
								},
							},
							type: 'object',
						},
					],
				},
			},
			[
				'#/components/schemas/Loop/allOf/0 is an allOf cycle through #/components/schemas/Loop',
				'#/components/schemas/Loop/allOf/0 is not an object, so its allOf cannot be flattened; Molda flattens allOf of objects only',
			],
		],
	] as [
		string,
		unknown,
		Record<string, unknown>,
		string[],
	][])('refuses %s, saying where', (_, schema, schemas, expected) => {
		expect(
			problemsOf(() => buildDocument(openapi(returning(schema), schemas))),
		).toEqual(expect.arrayContaining(expected))
	})

	it('refuses parameters that only reference each other', () => {
		const document = openapi({
			'/thing': {
				get: {
					operationId: 'getThing',
					parameters: [
						{
							$ref: '#/components/parameters/First',
						},
					],
					responses: {},
				},
			},
		})

		document.components = {
			parameters: {
				First: {
					$ref: '#/components/parameters/Second',
				},
				Second: {
					$ref: '#/components/parameters/First',
				},
			},
		}

		expect(problemsOf(() => buildDocument(document))).toContain(
			'#/paths/~1thing/get/parameters/0 is a $ref cycle through #/components/parameters/First',
		)
	})

	it('inlines a pointer into an array, named from where it is used', () => {
		const document = buildDocument(
			openapi(
				returning({
					$ref: '#/components/schemas/Pet/oneOf/1',
				}),
				{
					Pet: {
						oneOf: [
							{
								type: 'string',
							},
							{
								properties: {
									name: {
										type: 'string',
									},
								},
								type: 'object',
							},
						],
					},
				},
			),
		)

		expect(named(document, 'GetThingResponse').schema).toMatchObject({
			kind: 'object',
			properties: [
				{
					wireName: 'name',
				},
			],
		})
	})

	it('reports a component when the document has no components at all', () => {
		const document = openapi(
			returning({
				$ref: '#/components/schemas/Pet',
			}),
		)

		document.components = undefined

		expect(problemsOf(() => buildDocument(document))).toEqual([
			`${at} references #/components/schemas/Pet, which does not exist`,
		])
	})
})

describe('schemas that carry little', () => {
	/** The model of `schema` where a property holds it, so nothing names it. */
	function propertySchema(schema: unknown) {
		const holder = named(
			buildDocument(
				openapi(
					returning({
						properties: {
							value: schema,
						},
						type: 'object',
					}),
				),
			),
			'GetThingResponse',
		).schema

		return holder.kind === 'object' ? holder.properties[0]?.schema : undefined
	}

	it.each([
		[
			'type null',
			{
				type: 'null',
			},
			{
				kind: 'unknown',
				nullable: true,
			},
		],
		[
			'a type list with only null',
			{
				type: [
					'null',
				],
			},
			{
				kind: 'unknown',
				nullable: true,
			},
		],
		[
			'const null',
			{
				const: null,
				type: 'string',
			},
			{
				kind: 'string',
				nullable: true,
			},
		],
		[
			'an enum with only null',
			{
				enum: [
					null,
				],
			},
			{
				kind: 'unknown',
				nullable: true,
			},
		],
		[
			'a union of nulls',
			{
				oneOf: [
					{
						type: 'null',
					},
					{
						const: null,
					},
					{
						enum: [
							null,
						],
					},
					{
						type: [
							'null',
						],
					},
				],
			},
			{
				kind: 'unknown',
				nullable: true,
			},
		],
		[
			'a union of a boolean schema and null',
			{
				oneOf: [
					true,
					{
						type: 'null',
					},
				],
			},
			{
				kind: 'unknown',
				nullable: true,
			},
		],
		[
			'a schema of any value',
			true,
			{
				kind: 'unknown',
			},
		],
		[
			'an allOf of annotations alone',
			{
				allOf: [
					{
						description: 'Anything',
					},
					true,
				],
			},
			{
				description: 'Anything',
				kind: 'unknown',
			},
		],
		[
			'an enum of booleans',
			{
				enum: [
					true,
					false,
				],
			},
			{
				kind: 'boolean',
			},
		],
		[
			'an enum of fractions',
			{
				enum: [
					0.5,
					1.5,
				],
				format: 'float',
			},
			{
				format: 'float',
				kind: 'number',
			},
		],
		[
			'a media type of file content',
			{
				contentMediaType: 'image/png',
				type: 'string',
			},
			{
				format: 'binary',
				kind: 'string',
			},
		],
		[
			'base64 content',
			{
				contentEncoding: 'base64',
				type: 'string',
			},
			{
				format: 'byte',
				kind: 'string',
			},
		],
		[
			'items without a type',
			{
				items: {
					type: 'string',
				},
			},
			{
				items: {
					kind: 'string',
				},
				kind: 'array',
			},
		],
	])('reads %s', (_, schema, expected) => {
		expect(propertySchema(schema)).toEqual(expected)
	})

	it.each([
		[
			'3.0 booleans',
			{
				exclusiveMaximum: true,
				exclusiveMinimum: true,
				maximum: 10,
				minimum: 1,
				type: 'integer',
			},
		],
		[
			'3.1 numbers',
			{
				exclusiveMaximum: 10,
				exclusiveMinimum: 1,
				type: 'integer',
			},
		],
	])('reads exclusive bounds written as %s', (_, schema) => {
		expect(propertySchema(schema)).toEqual({
			exclusiveMaximum: 10,
			exclusiveMinimum: 1,
			format: 'int64',
			kind: 'integer',
		})
	})

	it('reads the numbers YAML makes of a string enum as text', () => {
		const document = buildDocument(
			openapi(
				returning({
					enum: [
						1,
						true,
						'two',
					],
					type: 'string',
				}),
			),
		)

		expect(named(document, 'GetThingResponse').schema).toMatchObject({
			kind: 'enum',
			values: [
				'1',
				'true',
				'two',
			],
			valueType: 'string',
		})
	})

	it('infers an object from its properties, and one with no properties allowed as empty', () => {
		const document = buildDocument(
			usingEvery({
				Closed: {
					additionalProperties: false,
					type: 'object',
				},
				Untyped: {
					properties: {
						id: {
							type: 'string',
						},
					},
				},
			}),
		)

		expect(named(document, 'Closed').schema).toEqual({
			kind: 'object',
			properties: [],
		})
		expect(named(document, 'Untyped').schema).toMatchObject({
			kind: 'object',
			properties: [
				{
					wireName: 'id',
				},
			],
		})
	})

	it('flattens the properties written beside an allOf with it', () => {
		const document = buildDocument(
			usingEvery({
				Base: {
					properties: {
						id: {
							type: 'string',
						},
					},
					type: 'object',
				},
				Pet: {
					allOf: [
						{
							$ref: '#/components/schemas/Base',
						},
					],
					properties: {
						name: {
							type: 'string',
						},
					},
					required: [
						'name',
						'id',
					],
				},
			}),
		)

		expect(named(document, 'Pet').schema).toMatchObject({
			properties: [
				{
					required: true,
					wireName: 'id',
				},
				{
					required: true,
					wireName: 'name',
				},
			],
		})
	})
})

describe('malformed schemas', () => {
	const at =
		'#/paths/~1thing/get/responses/200/content/application~1json/schema'
	const variants = [
		{
			$ref: '#/components/schemas/Cat',
		},
		{
			$ref: '#/components/schemas/Dog',
		},
	]
	const animals = {
		Cat: {
			properties: {
				kind: {
					type: 'string',
				},
			},
			type: 'object',
		},
		Dog: {
			properties: {
				kind: {
					type: 'string',
				},
			},
			type: 'object',
		},
	}

	it.each([
		[
			'a schema that is text',
			'string',
			`${at} is not a schema object`,
		],
		[
			'an unknown type',
			{
				type: 'text',
			},
			`${at} has type "text", which is not a JSON Schema type`,
		],
		[
			'a string enum with an object',
			{
				enum: [
					'a',
					{},
				],
				type: 'string',
			},
			`${at} has an enum value that is not a string`,
		],
		[
			'an enum of mixed types',
			{
				enum: [
					'a',
					1,
				],
			},
			`${at} mixes enum values of different types; Molda models string or integer enums`,
		],
		[
			'a discriminator with no property',
			{
				discriminator: {},
				oneOf: variants,
			},
			`${at}/discriminator has no propertyName`,
		],
		[
			'a mapping that is a list',
			{
				discriminator: {
					mapping: [
						'Cat',
					],
					propertyName: 'kind',
				},
				oneOf: variants,
			},
			`${at}/discriminator/mapping is not an object`,
		],
		[
			'a mapping to a number',
			{
				discriminator: {
					mapping: {
						cat: 1,
					},
					propertyName: 'kind',
				},
				oneOf: variants,
			},
			`${at}/discriminator/mapping/cat is not a $ref`,
		],
		[
			'a mapping outside the components',
			{
				discriminator: {
					mapping: {
						cat: '#/paths/Cat',
					},
					propertyName: 'kind',
				},
				oneOf: variants,
			},
			`${at}/discriminator/mapping/cat maps to #/paths/Cat; a discriminator maps to #/components/schemas only`,
		],
		[
			'an allOf member that has only rules of a string',
			{
				allOf: [
					{
						$ref: '#/components/schemas/Cat',
					},
					{
						minLength: 1,
					},
				],
			},
			`${at}/allOf/1 is not an object, so its allOf cannot be flattened; Molda flattens allOf of objects only`,
		],
		[
			'an allOf holding an allOf of a string',
			{
				allOf: [
					{
						$ref: '#/components/schemas/Cat',
					},
					{
						allOf: [
							{
								type: 'string',
							},
						],
					},
				],
			},
			`${at}/allOf/1 is not an object, so its allOf cannot be flattened; Molda flattens allOf of objects only`,
		],
		[
			'a property with no letter or digit',
			{
				properties: {
					'--': {
						type: 'string',
					},
				},
				type: 'object',
			},
			`${at}/properties/-- is named "--", which has no letter or digit to make an identifier from`,
		],
	])('refuses %s', (_, schema, expected) => {
		expect(
			problemsOf(() => buildDocument(openapi(returning(schema), animals))),
		).toEqual([
			expected,
		])
	})

	it('refuses a component whose name has no letter or digit', () => {
		expect(
			problemsOf(() =>
				buildDocument(
					usingEvery({
						'--': {
							type: 'string',
						},
					}),
				),
			),
		).toContain(
			'The component schema "--" has no letter or digit to name a type with',
		)
	})
})

describe('allOf that narrows a code', () => {
	const exception = {
		properties: {
			code: {
				type: 'string',
			},
			message: {
				type: 'string',
			},
		},
		type: 'object',
	}

	function codesOf(narrowing: unknown) {
		const document = buildDocument(
			openapi(
				{
					'/thing': {
						get: {
							operationId: 'getThing',
							responses: {
								'409': {
									content: {
										'application/json': {
											schema: {
												allOf: [
													{
														$ref: '#/components/schemas/Exception',
													},
													narrowing,
												],
											},
										},
									},
									description: 'Conflict',
								},
							},
						},
					},
				},
				{
					Exception: exception,
				},
			),
		)

		return operation(document, 'getThing')
	}

	it('reads a code pinned by const', () => {
		const read = codesOf({
			properties: {
				code: {
					const: 'thing.taken',
				},
			},
			type: 'object',
		})

		expect(read.errorCodes).toEqual([
			'thing.taken',
		])
		expect(read.responses[0]?.schema).toEqual({
			kind: 'ref',
			name: 'Exception',
		})
	})

	it.each([
		[
			'numbers',
			{
				properties: {
					code: {
						enum: [
							409,
						],
					},
				},
			},
		],
		[
			'no value',
			{
				properties: {
					code: {
						type: 'string',
					},
				},
			},
		],
		[
			'another rule of the object',
			{
				additionalProperties: false,
				properties: {
					code: {
						const: 'thing.taken',
					},
				},
			},
		],
		[
			'a list of required names alone',
			{
				required: [
					'code',
				],
			},
		],
	])('makes a type of its own when the member has %s', (_, narrowing) => {
		const read = codesOf(narrowing)

		expect(read.errorCodes).toEqual([])
		expect(read.responses[0]?.schema).toEqual({
			kind: 'ref',
			name: 'GetThingResponse409',
		})
	})
})

describe('malformed operations', () => {
	/** The problems of one GET on `/thing` declared as `declaration`. */
	function operationProblems(declaration: Record<string, unknown>) {
		return problemsOf(() =>
			buildDocument(
				openapi({
					'/thing': {
						get: {
							operationId: 'getThing',
							responses: {},
							...declaration,
						},
					},
				}),
			),
		)
	}

	it.each([
		[
			'a parameter with no name',
			{
				parameters: [
					{
						in: 'query',
					},
				],
			},
			'#/paths/~1thing/get/parameters/0 is not a parameter',
		],
		[
			'a parameter in the body',
			{
				parameters: [
					{
						in: 'body',
						name: 'pet',
					},
				],
			},
			'#/paths/~1thing/get/parameters/0 is in "body", which is not a parameter location',
		],
		[
			'a parameter with no letter or digit',
			{
				parameters: [
					{
						in: 'query',
						name: '$',
					},
				],
			},
			'#/paths/~1thing/get/parameters/0 is named "$", which has no letter or digit to make an identifier from',
		],
		[
			'a status class',
			{
				responses: {
					'2XX': {
						description: 'OK',
					},
				},
			},
			'#/paths/~1thing/get/responses/2XX is not a status Molda reads; use a three-digit status or default',
		],
		[
			'an id with no letter or digit',
			{
				operationId: '--',
			},
			'#/paths/~1thing/get has the id "--", which has no letter or digit to name a function with',
		],
		[
			'a tag with no letter or digit',
			{
				tags: [
					'--',
				],
			},
			'The tag "--" has no letter or digit to name a namespace with',
		],
		[
			'an object sent as raw bytes',
			{
				requestBody: {
					content: {
						'image/png': {
							schema: {
								properties: {},
								type: 'object',
							},
						},
					},
				},
			},
			'#/paths/~1thing/get/requestBody/content/image~1png/schema is a ref sent as image/png; Molda sends JSON, multipart, form or raw bytes',
		],
	])('refuses %s', (_, declaration, expected) => {
		expect(operationProblems(declaration)).toEqual([
			expected,
		])
	})

	it('refuses operations of one tag, and tags, that become one identifier', () => {
		const get = (operationId: string, tag: string) => ({
			get: {
				operationId,
				responses: {},
				tags: [
					tag,
				],
			},
		})

		expect(
			problemsOf(() =>
				buildDocument(
					openapi({
						'/a': get('list_pets', 'pet store'),
						'/b': get('listPets', 'pet store'),
						'/c': get('listToys', 'pet-store'),
					}),
				),
			),
		).toEqual([
			'Two operations of the tag pet store both become listPets: #/paths/~1a/get and #/paths/~1b/get; give one another operationId',
			'The tags "pet store" and "pet-store" both become the namespace petStore; rename one',
		])
	})
})

describe('operations that declare little', () => {
	it('reads a parameter described by a media type', () => {
		const document = buildDocument(
			openapi({
				'/thing': {
					get: {
						operationId: 'getThing',
						parameters: [
							{
								content: {
									'application/json': {
										schema: {
											type: 'integer',
										},
									},
								},
								description: 'How many',
								in: 'query',
								name: 'amount',
							},
							{
								content: {},
								in: 'query',
								name: 'anything',
							},
						],
						responses: {},
					},
				},
			}),
		)

		expect(operation(document, 'getThing').parameters).toMatchObject([
			{
				schema: {
					description: 'How many',
					kind: 'integer',
				},
				wireName: 'amount',
			},
			{
				schema: {
					kind: 'unknown',
				},
				wireName: 'anything',
			},
		])
	})

	it('has no body for a request body with no content', () => {
		const document = buildDocument(
			openapi({
				'/empty': {
					post: {
						operationId: 'empty',
						requestBody: {
							content: {},
						},
						responses: {},
					},
				},
				'/missing': {
					post: {
						operationId: 'missing',
						requestBody: {},
						responses: {},
					},
				},
			}),
		)

		expect(operation(document, 'empty')).not.toHaveProperty('body')
		expect(operation(document, 'missing')).not.toHaveProperty('body')
	})

	it('orders responses by status, default last, each with its own schema name', () => {
		const answer = {
			content: {
				'application/json': {
					schema: {
						properties: {
							id: {
								type: 'string',
							},
						},
						type: 'object',
					},
				},
			},
			description: 'An answer',
		}
		const document = buildDocument(
			openapi({
				'/thing': {
					get: {
						operationId: 'getThing',
						responses: {
							'200': answer,
							'204': 'No content',
							'404': answer,
							default: answer,
						},
					},
				},
			}),
		)

		expect(operation(document, 'getThing').responses).toEqual([
			{
				contentType: 'application/json',
				schema: {
					kind: 'ref',
					name: 'GetThingResponse',
				},
				status: 200,
			},
			{
				status: 204,
			},
			{
				contentType: 'application/json',
				schema: {
					kind: 'ref',
					name: 'GetThingResponse404',
				},
				status: 404,
			},
			{
				contentType: 'application/json',
				schema: {
					kind: 'ref',
					name: 'GetThingResponseDefault',
				},
				status: 'default',
			},
		])
	})

	it('builds an empty model from a document with no path, title or server', () => {
		const document: OpenApiDocument = {
			info: {},
			openapi: '3.1.0',
			paths: {
				'/nothing': null,
			},
			servers: [
				'https://a.example',
				{
					url: 'https://b.example',
				},
			],
		}

		expect(buildDocument(document)).toMatchObject({
			operations: [],
			schemas: [],
			servers: [
				'https://b.example',
			],
			tags: [],
			title: '',
			version: '',
		})
	})
})
