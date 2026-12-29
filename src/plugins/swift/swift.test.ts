import path from 'node:path'

import { beforeAll, describe, expect, it } from 'vitest'

import { SwiftContext } from './context.js'
import {
	pluginSwift,
	pluginSwiftClient,
	pluginSwiftNativeI18n,
	pluginSwiftNativeUI,
	pluginSwiftQuery,
	pluginSwiftTypes,
	pluginSwiftValidation,
} from './index.js'
import { escapeIdentifier, rawStringLiteral, stringLiteral } from './naming.js'

import { loadInput } from '@/input/load-input.js'
import { buildDocument } from '@/model/build-document.js'
import {
	enumCases,
	requestReached,
	requestShapes,
	unionVariants,
} from '@/model/derived-names.js'
import type { MoldaDocument, NamedSchema, Operation } from '@/model/types.js'
import type { GeneratedFile, PluginContext } from '@/plugin/types.js'

const FIXTURES = path.resolve(import.meta.dirname, '../../../fixtures')

const warnings: string[] = []
const context: PluginContext = {
	logger: {
		info: () => {},
		warn: (message) => warnings.push(message),
	},
	output: '/output',
}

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

function fileAt(files: GeneratedFile[], filePath: string): string {
	const file = files.find((candidate) => candidate.path === filePath)

	if (!file) {
		throw new Error(
			`No file ${filePath} among ${files.map((candidate) => candidate.path).join(', ')}`,
		)
	}

	return file.content
}

/** A one-operation document around `schemas`, the body and the answer given by name, with the request shapes the builder would name. */
function documentWith(
	schemas: NamedSchema[],
	operation: Partial<Operation> = {},
): MoldaDocument {
	const operations: Operation[] = [
		{
			errorCodes: [],
			extensions: {},
			id: 'saveThing',
			method: 'post',
			name: 'saveThing',
			parameters: [],
			path: '/things',
			responses: [],
			success: undefined,
			successStatuses: [],
			tag: 'default',
			...operation,
		},
	]
	// What the builder adds to a named schema: whether a request reaches it, and its request shape.
	const reached = requestReached(schemas, operations)
	const requestNames = requestShapes(schemas, operations, reached)

	return {
		facadeName: 'ThingsApi',
		operations,
		schemas: schemas.map((named) => ({
			...named,
			...(requestNames.has(named.name)
				? {
						requestName: requestNames.get(named.name)!,
					}
				: {}),
			...(reached.has(named.name)
				? {
						reachedByRequest: true,
					}
				: {}),
		})),
		servers: [],
		tags: [
			{
				identifier: 'default',
				name: 'default',
				typeName: 'DefaultApi',
			},
		],
		title: 'Things',
		version: '1',
	}
}

describe('naming', () => {
	it('escapes Swift keywords with backticks and leaves other names alone', () => {
		expect(escapeIdentifier('default')).toBe('`default`')
		expect(escapeIdentifier('protocol')).toBe('`protocol`')
		expect(escapeIdentifier('self')).toBe('`self`')
		expect(escapeIdentifier('Type')).toBe('`Type`')
		expect(escapeIdentifier('name')).toBe('name')
		expect(escapeIdentifier('description')).toBe('description')
	})

	it('writes string literals with quotes, backslashes and control characters escaped', () => {
		expect(stringLiteral('a "b" \\ c\n\td')).toBe('"a \\"b\\" \\\\ c\\n\\td"')
		expect(stringLiteral('\u0001')).toBe('"\\u{1}"')
		expect(stringLiteral('é ✓')).toBe('"é ✓"')
	})

	it('keeps a pattern as written in a raw string, with enough # to stay closed', () => {
		expect(rawStringLiteral('^\\d+$')).toBe('#"^\\d+$"#')
		expect(rawStringLiteral('a"#b')).toBe('##"a"#b"##')
		expect(rawStringLiteral('a\\#b')).toBe('##"a\\#b"##')
		expect(rawStringLiteral('line\nbreak')).toBe('"line\\nbreak"')
	})

	it('takes enum and union case names from the model as they are', () => {
		const swift = new SwiftContext(documentWith([]), 'Things')

		expect(
			swift.enumCases({
				cases: enumCases([
					'console:member.invite',
					'unknown',
					1,
					-1,
				]),
			}),
		).toEqual([
			'consoleMemberInvite',
			'unknownValue',
			'value1',
			'valueMinus1',
		])
		expect(
			swift.unionCaseNames({
				kind: 'union',
				variants: unionVariants('Meta', [
					{
						kind: 'ref',
						name: 'MetaVariant1',
					},
					{
						kind: 'ref',
						name: 'Cat',
					},
					{
						kind: 'string',
					},
				]),
			}),
		).toEqual([
			'variant1',
			'cat',
			'variant3',
		])
	})

	it('names the facade from the model, or the option', () => {
		const document = documentWith([])

		expect(new SwiftContext(document, 'Things').facade).toBe('ThingsApi')
		expect(new SwiftContext(document, 'Things', 'Client').facade).toBe('Client')
		expect(() =>
			pluginSwift({
				facade: 'a-b',
				module: 'Things',
			}),
		).toThrow(/facade must be a Swift identifier/)
	})

	it('refuses a module name that is not a Swift identifier', () => {
		expect(() =>
			pluginSwift({
				module: 'customer-api',
			}),
		).toThrow(/module must be a Swift identifier/)
		expect(() =>
			pluginSwiftTypes({
				module: 'default',
			}),
		).toThrow(/molda\/swift-types/)
	})
})

describe('cats.yaml', () => {
	let document: MoldaDocument

	beforeAll(async () => {
		document = await modelOf('cats.yaml')
	})

	it('writes one sorted file per schema, conformance and tag under <output>/<module>', async () => {
		const files = await pluginSwift({
			module: 'Cats',
			output: './ios/Sources/',
		}).generate(document, context)

		expect(files.map((file) => file.path)).toEqual([
			'ios/Sources/Cats/Types/Cat.swift',
			'ios/Sources/Cats/Types/Dog.swift',
			'ios/Sources/Cats/Types/DogBreed.swift',
			'ios/Sources/Cats/Types/Pet.swift',
			'ios/Sources/Cats/Types/ProblemDetails.swift',
			'ios/Sources/Cats/Validation/Cat+Validatable.swift',
			'ios/Sources/Cats/Validation/Dog+Validatable.swift',
			'ios/Sources/Cats/Validation/DogBreed+Validatable.swift',
			'ios/Sources/Cats/Validation/Pet+Validatable.swift',
			'ios/Sources/Cats/Validation/ProblemDetails+Validatable.swift',
			'ios/Sources/Cats/Client/CatsApi.swift',
			'ios/Sources/Cats/Client/PetApi.swift',
			'ios/Sources/Cats/Query/PetApi+Query.swift',
		])
	})

	it('is the four plugins together, byte for byte, every time', async () => {
		const options = {
			module: 'Cats',
		}
		const preset = await pluginSwift(options).generate(document, context)
		const again = await pluginSwift(options).generate(document, context)
		const separate = [
			...(await pluginSwiftTypes(options).generate(document, context)),
			...(await pluginSwiftValidation(options).generate(document, context)),
			...(await pluginSwiftClient(options).generate(document, context)),
			...(await pluginSwiftQuery(options).generate(document, context)),
		]

		expect(again).toEqual(preset)
		expect(separate).toEqual(preset)
	})

	it('leaves the query helpers out with query: false', async () => {
		const files = await pluginSwift({
			module: 'Cats',
			query: false,
		}).generate(document, context)

		expect(files.some((file) => file.path.includes('/Query/'))).toBe(false)
		expect(files).toHaveLength(12)
	})

	it('declares Cat with wire keys, the default and the calendar date', async () => {
		const files = await pluginSwiftTypes({
			module: 'Cats',
		}).generate(document, context)
		const cat = fileAt(files, 'Cats/Types/Cat.swift')

		expect(cat).toContain('public struct Cat: Codable, Hashable, Sendable {')
		expect(cat).toContain('case petType = "pet_type"')
		expect(cat).toContain('public var hunts: Bool')
		expect(cat).toContain('hunts: Bool = true,')
		expect(cat).toContain(
			'self.hunts = try container.decodeIfPresent(Bool.self, forKey: .hunts) ?? true',
		)
		expect(cat).toContain('public var birthDate: CalendarDate?')
		expect(cat).toContain(
			'try container.encodeIfPresent(self.nicknames, forKey: .nicknames)',
		)
	})

	it('decodes Pet by its discriminator, keeping an unknown value', async () => {
		const files = await pluginSwiftTypes({
			module: 'Cats',
		}).generate(document, context)
		const pet = fileAt(files, 'Cats/Types/Pet.swift')

		expect(pet).toContain(
			'switch try? decoder.discriminatorValue(forKey: "pet_type") {',
		)
		expect(pet).toContain('case "cat": self = .cat(try Cat(from: decoder))')
		expect(pet).toContain(
			'default: self = .unknown(try JSONValue(from: decoder))',
		)
	})

	it('emits the rules with the constraints, in property order', async () => {
		const files = await pluginSwiftValidation({
			module: 'Cats',
		}).generate(document, context)

		expect(fileAt(files, 'Cats/Validation/Cat+Validatable.swift')).toContain(
			[
				'        context.string(self.name, at: "name", minLength: 2, maxLength: 40, pattern: #"^[A-Za-z ]+$"#)',
				'        context.integer(self.lives, at: "lives", minimum: 1, maximum: 9)',
				'        context.array(self.nicknames, at: "nicknames", maxItems: 3)',
			].join('\n'),
		)
		expect(fileAt(files, 'Cats/Validation/Dog+Validatable.swift')).toContain(
			'context.number(self.weightKg, at: "weight_kg", exclusiveMinimum: 0)',
		)
		expect(
			fileAt(files, 'Cats/Validation/DogBreed+Validatable.swift'),
		).toContain('context.known(self)')
	})

	it('builds the request of each operation', async () => {
		const files = await pluginSwiftClient({
			module: 'Cats',
		}).generate(document, context)
		const api = fileAt(files, 'Cats/Client/PetApi.swift')

		expect(api).toContain(
			'public func createPet(body: Pet) async throws(MoldaError) -> Pet {',
		)
		expect(api).toContain(
			'return try await self.client.send(request, expecting: Pet.self, success: [201])',
		)
		expect(api).toContain(
			'let request = HTTPRequest(method: .get, path: "/pets/\\(HTTPRequest.escapePathParameter(HTTPRequest.queryValue(petId)))", pathTemplate: "/pets/{petId}", isIdempotent: true)',
		)
		expect(fileAt(files, 'Cats/Client/CatsApi.swift')).toContain(
			'self.pet = PetApi(client: client)',
		)
		// Only a path with parameters carries its template: the plain path is its own.
		expect(api).toMatch(/HTTPRequest\(method: \.post, path: "\/pets"\)/)
	})
})

describe('edge-cases.yaml', () => {
	let files: GeneratedFile[]

	beforeAll(async () => {
		files = await pluginSwift({
			module: 'EdgeCases',
		}).generate(await modelOf('edge-cases.yaml'), context)
	})

	it('reads format: byte as Data through Base64Format, whatever the decoder', () => {
		const attachment = fileAt(files, 'EdgeCases/Types/Attachment.swift')

		expect(attachment).toContain('public var content: Data?')
		expect(attachment).toContain(
			'self.content = try container.decodeIfPresent(Base64Format.self, forKey: .content)',
		)
		expect(attachment).toContain(
			'try container.encodeIfPresent(self.content, format: Base64Format.self, forKey: .content)',
		)
	})

	it('reads a PATCH property that is optional and nullable as a Field', () => {
		const body = fileAt(files, 'EdgeCases/Types/UpdateOrderBody.swift')

		expect(body).toContain('public var note: Field<String>')
		expect(body).toContain('note: Field<String> = .absent,')
		expect(body).toContain(
			'self.note = try container.decodeField(String.self, forKey: .note)',
		)
		expect(
			fileAt(files, 'EdgeCases/Validation/UpdateOrderBody+Validatable.swift'),
		).toContain('context.string(self.note.value, at: "note", maxLength: 500)')
	})

	it('names the wire format of date-times, decimals and UUIDs', () => {
		const order = fileAt(files, 'EdgeCases/Types/Order.swift')

		expect(order).toContain(
			'self.createdAt = try container.decode(DateTimeFormat.self, forKey: .createdAt)',
		)
		expect(order).toContain(
			'try container.encode(self.orderId, format: UUIDFormat.self, forKey: .orderId)',
		)
		expect(fileAt(files, 'EdgeCases/Types/Money.swift')).toContain(
			'self.amount = try container.decode(DecimalFormat.self, forKey: .amount)',
		)
	})

	it('keeps a deprecated property behind a computed one, so the module raises no warning', () => {
		const order = fileAt(files, 'EdgeCases/Types/Order.swift')

		expect(order).toContain(
			[
				'    @available(*, deprecated)',
				'    public var legacyReference: String? {',
				'        get { _legacyReference }',
				'        set { _legacyReference = newValue }',
				'    }',
				'    var _legacyReference: String?',
			].join('\n'),
		)
		expect(order).toContain('self._legacyReference = legacyReference')
	})

	it('writes the fallback, the error codes and the untagged operations', () => {
		expect(fileAt(files, 'EdgeCases/Types/OrderStatus.swift')).toContain(
			'public static let fallback: OrderStatus = .draft',
		)

		const orderApi = fileAt(files, 'EdgeCases/Client/OrderApi.swift')

		const errorCodes = fileAt(
			files,
			'EdgeCases/Client/CreateOrderErrorCode.swift',
		)

		expect(orderApi).not.toContain('enum CreateOrderErrorCode')
		expect(errorCodes).toContain(
			'\npublic enum CreateOrderErrorCode: OpenEnum {',
		)
		expect(errorCodes).toContain('case .orderAlreadyPaid: "order.already_paid"')
		expect(orderApi).toContain(
			'public func listOrders(status: ListOrdersStatus? = nil, nextCursor: Field<String> = .absent)',
		)
		expect(orderApi).toContain(
			'@available(*, deprecated)\n    public func updateOrder(',
		)
		expect(fileAt(files, 'EdgeCases/Client/EdgeCasesApi.swift')).toContain(
			'public let `default`: DefaultApi',
		)
		expect(fileAt(files, 'EdgeCases/Client/UploadApi.swift')).toContain(
			'form.append("file", data: body.file, fileName: "file")',
		)
	})
})

describe('readOnly, writeOnly and names', () => {
	const owner: NamedSchema = {
		name: 'Owner',
		schema: {
			kind: 'object',
			properties: [
				{
					name: 'id',
					readOnly: true,
					required: true,
					schema: {
						format: 'uuid',
						kind: 'string',
					},
					wireName: 'id',
					writeOnly: false,
				},
				{
					name: 'secret',
					readOnly: false,
					required: true,
					schema: {
						kind: 'string',
					},
					wireName: 'secret',
					writeOnly: true,
				},
			],
		},
	}
	const thing: NamedSchema = {
		name: 'Thing',
		schema: {
			kind: 'object',
			properties: [
				{
					name: 'owner',
					readOnly: false,
					required: true,
					schema: {
						kind: 'ref',
						name: 'Owner',
					},
					wireName: 'owner',
					writeOnly: false,
				},
				{
					name: 'when',
					readOnly: false,
					required: false,
					schema: {
						format: 'date-time',
						kind: 'string',
					},
					wireName: 'when',
					writeOnly: false,
				},
			],
		},
	}
	const operation: Partial<Operation> = {
		body: {
			contentType: 'json',
			mediaType: 'application/json',
			required: true,
			schema: {
				kind: 'ref',
				name: 'Thing',
			},
		},
		responses: [
			{
				contentType: 'application/json',
				schema: {
					kind: 'ref',
					name: 'Thing',
				},
				status: 200,
			},
		],
		success: {
			contentType: 'application/json',
			schema: {
				kind: 'ref',
				name: 'Thing',
			},
			status: 200,
		},
	}

	it('gives a request body a <Name>Request without readOnly, all the way down', async () => {
		const document = documentWith(
			[
				owner,
				thing,
			],
			operation,
		)
		const files = await pluginSwift({
			module: 'Things',
		}).generate(document, context)

		expect(
			files.map((file) => file.path).filter((file) => file.includes('/Types/')),
		).toEqual([
			'Things/Types/Owner.swift',
			'Things/Types/OwnerRequest.swift',
			'Things/Types/Thing.swift',
			'Things/Types/ThingRequest.swift',
		])

		const ownerRequest = fileAt(files, 'Things/Types/OwnerRequest.swift')

		expect(ownerRequest).not.toContain('public var id')
		expect(ownerRequest).toContain('public var secret: String\n')
		expect(fileAt(files, 'Things/Types/ThingRequest.swift')).toContain(
			'public var owner: OwnerRequest',
		)
		// A response may leave a writeOnly property out.
		expect(fileAt(files, 'Things/Types/Owner.swift')).toContain(
			'public var secret: String?',
		)
		expect(fileAt(files, 'Things/Client/DefaultApi.swift')).toContain(
			'public func saveThing(body: ThingRequest) async throws(MoldaError) -> Thing {',
		)
	})

	it('refuses a <Name>Request the document already declares', () => {
		const taken: NamedSchema = {
			name: 'ThingRequest',
			schema: {
				kind: 'map',
				values: {
					kind: 'string',
				},
			},
		}

		expect(
			() =>
				new SwiftContext(
					documentWith(
						[
							owner,
							thing,
							taken,
						],
						operation,
					),
					'Things',
				),
		).toThrow(
			/the schema ThingRequest and the request shape of Thing would both be the type ThingRequest/,
		)
	})

	it('qualifies a Foundation name the document takes for itself', async () => {
		const date: NamedSchema = {
			name: 'Date',
			schema: {
				kind: 'string',
			},
		}
		const files = await pluginSwiftTypes({
			module: 'Things',
		}).generate(
			documentWith(
				[
					date,
					owner,
					thing,
				],
				operation,
			),
			context,
		)

		expect(fileAt(files, 'Things/Types/Thing.swift')).toContain(
			'public var when: Foundation.Date?',
		)
		expect(fileAt(files, 'Things/Types/Date.swift')).toContain(
			'public typealias Date = String',
		)
	})

	it('refuses two Swift types with one name', () => {
		const clash: NamedSchema = {
			name: 'DefaultApi',
			schema: {
				kind: 'string',
			},
		}

		expect(
			() =>
				new SwiftContext(
					documentWith([
						clash,
					]),
					'Things',
				),
		).toThrow(
			/the schema DefaultApi and the operations of the tag default would both be the type DefaultApi/,
		)
		expect(
			() =>
				new SwiftContext(
					documentWith([
						clash,
					]),
					'DefaultApi',
				),
		).toThrow(/would both be the type DefaultApi/)
	})

	it("refuses a facade option named like a schema with the model's message, as Kotlin does", () => {
		expect(() =>
			pluginSwiftTypes({
				facade: 'Owner',
				module: 'Things',
			}).generate(
				documentWith([
					owner,
				]),
				context,
			),
		).toThrow(
			'the schema Owner and the client facade Owner would both be the type Owner; rename one of them',
		)
	})

	it('makes a keyword parameter a label with a name of its own', async () => {
		const files = await pluginSwiftClient({
			module: 'Things',
		}).generate(
			documentWith([], {
				method: 'get',
				parameters: [
					{
						location: 'path',
						name: 'self',
						required: true,
						schema: {
							format: 'int64',
							kind: 'integer',
						},
						wireName: 'self',
					},
					{
						location: 'query',
						name: 'default',
						required: false,
						schema: {
							kind: 'boolean',
						},
						wireName: 'default',
					},
				],
				path: '/things/{self}',
			}),
			context,
		)
		const api = fileAt(files, 'Things/Client/DefaultApi.swift')

		expect(api).toContain(
			'public func saveThing(self selfValue: Int64, default defaultValue: Bool? = nil) async throws(MoldaError) {',
		)
		expect(api).toContain(
			'path: "/things/\\(HTTPRequest.escapePathParameter(HTTPRequest.queryValue(selfValue)))"',
		)
		expect(api).toContain(
			'request.appendQuery("default", defaultValue.map { HTTPRequest.queryValue($0) })',
		)
	})

	it('generates an unavailable stub for a body it cannot send, and says so', async () => {
		warnings.length = 0

		const files = await pluginSwiftClient({
			module: 'Things',
		}).generate(
			documentWith([], {
				body: {
					contentType: 'multipart',
					mediaType: 'multipart/form-data',
					required: true,
					schema: {
						items: {
							kind: 'string',
						},
						kind: 'array',
					},
				},
			}),
			context,
		)

		expect(fileAt(files, 'Things/Client/DefaultApi.swift')).toContain(
			'@available(*, unavailable, message: "Molda sends a multipart/form-data body only when its schema is an object; the schema of saveThing is of kind array")',
		)
		expect(warnings).toHaveLength(1)
	})
})

describe('query helpers', () => {
	let edgeCases: MoldaDocument
	let consoleDocument: MoldaDocument

	beforeAll(async () => {
		edgeCases = await modelOf('edge-cases.yaml')
		consoleDocument = await modelOf('turystack-console.json')
	})

	it('builds a read, its pages and a write on the tag API, keyed by wire names without headers', async () => {
		const files = await pluginSwiftQuery({
			module: 'EdgeCases',
		}).generate(edgeCases, context)
		const order = fileAt(files, 'EdgeCases/Query/OrderApi+Query.swift')

		expect(order).toContain('import MoldaQuery')
		expect(order).toContain('extension OrderApi {')
		expect(order).toContain(
			'public func listOrdersQuery(status: ListOrdersStatus? = nil, nextCursor: Field<String> = .absent) -> QueryRequest<ListOrdersResponse> {',
		)
		expect(order).toContain(
			'QueryRequest(key: QueryKey(["order", "listOrders"], ["status": status, "next_cursor": nextCursor])) { try await self.listOrders(status: status, nextCursor: nextCursor) }',
		)
		expect(order).toContain(
			'key: QueryKey(["order", "listOrders", "infinite"], ["status": status]),',
		)
		expect(order).toContain(
			'fetch: { cursor in try await self.listOrders(status: status, nextCursor: cursor.map { Field.value($0) } ?? .absent) },',
		)
		expect(order).toContain('nextCursor: { response in response.nextCursor },')
		expect(order).toContain('items: { response in response.data }')
		// A header is sent, never part of the key; the default invalidation is the tag.
		expect(order).toContain(
			'public func postOrdersOrderIdCancelMutation(orderId: UUID, xRequestId: String? = nil, invalidates: [QueryKey] = [QueryKey("order")]) -> MutationRequest<Void, Void> {',
		)
		expect(order).toContain(
			'MutationRequest(invalidates: invalidates) { _ in try await self.postOrdersOrderIdCancel(orderId: orderId, xRequestId: xRequestId) }',
		)
		expect(order).toMatch(
			/@available\(\*, deprecated\)\n {4}public func updateOrderMutation\(/,
		)
	})

	it('reads the next cursor through the cursor variant of a meta union', async () => {
		const files = await pluginSwiftQuery({
			module: 'Console',
		}).generate(consoleDocument, context)
		const role = fileAt(files, 'Console/Query/RoleApi+Query.swift')

		expect(role).toContain(
			'nextCursor: { response in guard case .cursor(let cursor) = response.meta else { return nil }; return cursor.nextCursor },',
		)
		expect(role).toContain(
			'public func getConsoleRolesInfiniteQuery(limit: GetConsoleRolesLimit? = nil, page: GetConsoleRolesPage? = nil, previousCursor: String? = nil, sort: String? = nil) -> InfiniteQueryRequest<GetConsoleRolesResponse, Role> {',
		)
		expect(role).toContain(
			'public func postConsoleRolesMutation(invalidates: [QueryKey] = [QueryKey("role")]) -> MutationRequest<PostConsoleRolesBody, Role> {',
		)
	})

	it('passes a keyword parameter by its label and gives a write no helper it cannot send', async () => {
		warnings.length = 0

		const keywords = await pluginSwiftQuery({
			module: 'Things',
		}).generate(
			documentWith([], {
				method: 'get',
				parameters: [
					{
						location: 'path',
						name: 'self',
						required: true,
						schema: {
							format: 'int64',
							kind: 'integer',
						},
						wireName: 'self',
					},
				],
				path: '/things/{self}',
			}),
			context,
		)

		expect(fileAt(keywords, 'Things/Query/DefaultApi+Query.swift')).toContain(
			'public func saveThingQuery(self selfValue: Int64) -> QueryRequest<Void> {\n        QueryRequest(key: QueryKey(["default", "saveThing"], ["self": selfValue])) { try await self.saveThing(self: selfValue) }',
		)

		const stub = await pluginSwiftQuery({
			module: 'Things',
		}).generate(
			documentWith([], {
				body: {
					contentType: 'multipart',
					mediaType: 'multipart/form-data',
					required: true,
					schema: {
						items: {
							kind: 'string',
						},
						kind: 'array',
					},
				},
			}),
			context,
		)

		expect(stub).toEqual([])
		expect(warnings).toEqual([
			'molda/swift-query: saveThing has no saveThingMutation: its method is unavailable (Molda sends a multipart/form-data body only when its schema is an object; the schema of saveThing is of kind array)',
		])
	})

	it('refuses a helper named like an operation of its tag', () => {
		const document = documentWith([], {
			method: 'get',
		})
		const shadow: Operation = {
			...document.operations[0]!,
			id: 'saveThingQuery',
			method: 'post',
			name: 'saveThingQuery',
		}

		expect(() =>
			pluginSwiftQuery({
				module: 'Things',
			}).generate(
				{
					...document,
					operations: [
						...document.operations,
						shadow,
					],
				},
				context,
			),
		).toThrow(
			'the operation saveThingQuery and the query helper of saveThing would both be DefaultApi.saveThingQuery; rename one operation',
		)
	})
})

describe('parity.yaml', () => {
	let files: GeneratedFile[]

	beforeAll(async () => {
		files = await pluginSwift({
			module: 'Parity',
		}).generate(await modelOf('parity.yaml'), context)
	})

	it('keeps a decimal string as a string on the wire and writes a required null', () => {
		const invoice = fileAt(files, 'Parity/Types/Invoice.swift')

		expect(invoice).toContain('public var amount: Decimal')
		expect(invoice).toContain(
			'try container.encode(self.amount, format: DecimalStringFormat.self, forKey: .amount)',
		)
		expect(invoice).toContain(
			'try container.encode(self.assignee, forKey: .assignee)',
		)
		expect(invoice).toContain(
			'try container.encode(self.currency, forKey: .currency)',
		)
	})

	it('takes every documented 2xx as success and never the 303', () => {
		expect(fileAt(files, 'Parity/Client/InvoiceApi.swift')).toContain(
			'expecting: Invoice.self, success: [200, 201])',
		)
	})

	it('picks an inline variant by its own discriminator values', () => {
		const event = fileAt(files, 'Parity/Types/Event.swift')

		expect(event).toContain(
			'case "created": self = .variant1(try EventVariant1(from: decoder))',
		)
		expect(event).toContain(
			'case "paid", "refunded": self = .variant2(try EventVariant2(from: decoder))',
		)
		expect(event).toContain(
			'case "EventNote": self = .note(try EventNote(from: decoder))',
		)
	})

	it('names the facade and the cases from the model', () => {
		expect(fileAt(files, 'Parity/Client/ParityApi.swift')).toContain(
			'public struct ParityApi: Sendable {',
		)
		expect(fileAt(files, 'Parity/Types/InvoiceStatus.swift')).toContain(
			'public static let knownCases: [InvoiceStatus] = [.draft, .paid, .rawValueValue, .value2fa, .unknownValue, .aB, .aB7]',
		)
		expect(fileAt(files, 'Parity/Types/Priority.swift')).toContain(
			'case .valueMinus1: -1',
		)
	})
})

describe('a client named like its module', () => {
	const generate = async (options: { facade?: string; module: string }) => {
		warnings.length = 0
		await pluginSwiftClient(options).generate(
			await modelOf('edge-cases.yaml'),
			context,
		)

		return warnings.filter((warning) => warning.includes("module's name"))
	}

	it("is warned about: its types could not be told from another module's", async () => {
		const [warning, ...others] = await generate({
			facade: 'CustomerApi',
			module: 'CustomerApi',
		})

		expect(others).toEqual([])
		expect(warning).toContain('such as "CustomerClient"')
	})

	it('is warned about when the name is the default one', async () => {
		expect(
			await generate({
				module: 'EdgeCasesApi',
			}),
		).toHaveLength(1)
	})

	it('passes with a name of its own', async () => {
		expect(
			await generate({
				facade: 'CustomerClient',
				module: 'CustomerApi',
			}),
		).toEqual([])
	})
})

describe('labels, native-ui options and progress', () => {
	it('gives every enum value its label key, an error-code enum included', async () => {
		const files = pluginSwiftTypes({
			module: 'EdgeCases',
		}).generate(await modelOf('edge-cases.yaml'), context) as GeneratedFile[]
		const status = fileAt(files, 'EdgeCases/Types/OrderStatus.swift')

		expect(status).toContain(
			'        case .shipped: "order.enums.OrderStatus.shipped"',
		)
		expect(status).toContain('        case .unknown: OpenEnumLabel.unknownKey')

		const client = (await pluginSwiftClient({
			module: 'EdgeCases',
		}).generate(await modelOf('edge-cases.yaml'), context)) as GeneratedFile[]

		expect(
			fileAt(client, 'EdgeCases/Client/CreateOrderErrorCode.swift'),
		).toContain(
			'case .orderLimitReached: "order.enums.CreateOrderErrorCode.orderLimitReached"',
		)
	})

	it('writes the native-ui options only with nativeUI on', async () => {
		const document = await modelOf('edge-cases.yaml')
		const preset = (await pluginSwift({
			module: 'EdgeCases',
		}).generate(document, context)) as GeneratedFile[]

		expect(preset.some((file) => file.path.includes('/Options/'))).toBe(false)

		const withOptions = (await pluginSwift({
			module: 'EdgeCases',
			nativeUI: true,
		}).generate(document, context)) as GeneratedFile[]
		const priority = fileAt(
			withOptions,
			'EdgeCases/Options/Priority+Options.swift',
		)

		expect(priority).toContain('extension Priority: EnumOptions {')
		expect(priority).toContain(
			'EnumOption(id: "2", labelKey: "order.enums.Priority.value2", value: .value2),',
		)
		expect(priority).not.toContain('NativeUI')
		expect(
			withOptions.filter((file) => file.path.includes('/Options/')),
		).toEqual(
			pluginSwiftNativeUI({
				module: 'EdgeCases',
			}).generate(document, context),
		)
	})

	it('marks a POST with an Idempotency-Key header idempotent and sends the caller`s key or a new one', async () => {
		const document = await modelOf('edge-cases.yaml')
		const files = (await pluginSwiftClient({
			module: 'EdgeCases',
		}).generate(document, context)) as GeneratedFile[]
		const order = fileAt(files, 'EdgeCases/Client/OrderApi.swift')

		expect(order).toContain(
			'public func createOrder(body: OrderInput, idempotencyKey: String? = nil) async throws(MoldaError) -> Order {',
		)
		expect(order).toContain(
			'var request = HTTPRequest(method: .post, path: "/orders", isIdempotent: true)',
		)
		expect(order).toContain(
			'request.headers["Idempotency-Key"] = idempotencyKey ?? HTTPRequest.newIdempotencyKey()',
		)
		expect(order).toContain(
			'is sent as `Idempotency-Key`, and `nil` sends a key made once for this call',
		)
		// A POST without the header stays a write sent once.
		expect(order).toContain(
			'HTTPRequest(method: .post, path: "/orders/\\(HTTPRequest.escapePathParameter(HTTPRequest.queryValue(orderId)))/cancel", pathTemplate: "/orders/{order_id}/cancel")',
		)

		const query = fileAt(
			await pluginSwiftQuery({
				module: 'EdgeCases',
			}).generate(document, context),
			'EdgeCases/Query/OrderApi+Query.swift',
		)

		expect(query).toContain(
			'public func createOrderMutation(idempotencyKey: String? = nil, ',
		)
	})

	it('gives a progress handler to the operations that move a file and reads a download raw', async () => {
		const files = (await pluginSwiftClient({
			module: 'EdgeCases',
		}).generate(await modelOf('edge-cases.yaml'), context)) as GeneratedFile[]
		const upload = fileAt(files, 'EdgeCases/Client/UploadApi.swift')

		expect(upload).toContain(
			'public func downloadAttachment(attachmentId: String, timeout: Duration? = nil, progress: TransferProgressHandler? = nil) async throws(MoldaError) -> Data {',
		)
		expect(upload).toContain(
			'let request = HTTPRequest(method: .get, path: "/uploads/\\(HTTPRequest.escapePathParameter(attachmentId))/content", pathTemplate: "/uploads/{attachment_id}/content", isIdempotent: true, timeout: timeout, progress: progress)',
		)
		expect(upload).toContain(
			'return try await self.client.send(request, expecting: Data.self, success: [200])',
		)
		expect(upload).not.toContain('Base64Format')
		expect(fileAt(files, 'EdgeCases/Client/OrderApi.swift')).not.toContain(
			'progress',
		)
		expect(fileAt(files, 'EdgeCases/Client/OrderApi.swift')).not.toContain(
			'timeout',
		)
	})

	it('names the timeout after the operation’s parameters, and spells Duration out when a schema takes the name', async () => {
		const parity = fileAt(
			(await pluginSwiftClient({
				module: 'Parity',
			}).generate(await modelOf('parity.yaml'), context)) as GeneratedFile[],
			'Parity/Client/InvoiceApi.swift',
		)

		expect(parity).toContain(
			'transferTimeout: Duration? = nil, transferProgress: TransferProgressHandler? = nil)',
		)
		expect(parity).toContain(
			'timeout: transferTimeout, progress: transferProgress)',
		)

		const document = await modelOf('edge-cases.yaml')
		const shadowed = {
			...document,
			schemas: [
				...document.schemas,
				{
					name: 'Duration',
					schema: {
						kind: 'string' as const,
					},
				},
			],
		}
		const upload = fileAt(
			(await pluginSwiftClient({
				module: 'EdgeCases',
			}).generate(shadowed, context)) as GeneratedFile[],
			'EdgeCases/Client/UploadApi.swift',
		)

		expect(upload).toContain('timeout: Swift.Duration? = nil')
	})

	it('writes the words through native-i18n only with nativeI18n on, and imports NativeI18n only there', async () => {
		const document = await modelOf('edge-cases.yaml')
		const preset = (await pluginSwift({
			module: 'EdgeCases',
			nativeUI: true,
		}).generate(document, context)) as GeneratedFile[]

		expect(preset.some((file) => file.content.includes('NativeI18n'))).toBe(
			false,
		)

		const withWords = (await pluginSwift({
			module: 'EdgeCases',
			nativeI18n: true,
		}).generate(document, context)) as GeneratedFile[]
		const words = withWords.filter((file) => file.path.includes('/Words/'))

		expect(words.map((file) => file.path)).toEqual(
			(
				pluginSwiftNativeI18n({
					module: 'EdgeCases',
				}).generate(document, context) as GeneratedFile[]
			).map((file) => file.path),
		)
		expect(
			withWords
				.filter((file) => file.content.includes('import NativeI18n'))
				.map((file) => file.path),
		).toEqual(words.map((file) => file.path))

		const status = fileAt(withWords, 'EdgeCases/Words/OrderStatus+Words.swift')

		expect(status).toContain('extension OrderStatus {\n    /// The value')
		expect(status).toContain(
			'    public var label: String { label(TuryWords.current.text) }',
		)
		expect(status).toContain(
			'extension EnumOption where Value == OrderStatus {',
		)
		expect(
			fileAt(withWords, 'EdgeCases/Words/CreateOrderErrorCode+Words.swift'),
		).toContain('extension CreateOrderErrorCode {')
		expect(
			fileAt(withWords, 'EdgeCases/Words/ValidationIssue+Words.swift'),
		).toContain(
			'    public var message: String { TuryWords.current.text("transfer.rowError.\\(messageKey)") ?? messageKey }',
		)
	})

	it('marks the conformances of a deprecated type deprecated', async () => {
		const files = (await pluginSwift({
			module: 'Parity',
			nativeUI: true,
		}).generate(await modelOf('parity.yaml'), context)) as GeneratedFile[]

		const words = (await pluginSwiftNativeI18n({
			module: 'Parity',
		}).generate(await modelOf('parity.yaml'), context)) as GeneratedFile[]

		expect(fileAt(words, 'Parity/Words/InvoiceChannel+Words.swift')).toContain(
			'@available(*, deprecated)\nextension InvoiceChannel {',
		)

		for (const file of [
			'Parity/Validation/InvoiceChannel+Validatable.swift',
			'Parity/Options/InvoiceChannel+Options.swift',
		]) {
			expect(fileAt(files, file)).toContain(
				'@available(*, deprecated)\nextension InvoiceChannel:',
			)
		}
	})
})
