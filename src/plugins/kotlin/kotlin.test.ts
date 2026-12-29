import path from 'node:path'

import { describe, expect, it } from 'vitest'

import {
	pluginKotlin,
	pluginKotlinClient,
	pluginKotlinQuery,
	pluginKotlinTypes,
	pluginKotlinValidation,
} from './index.js'
import { KotlinFile } from './kotlin-file.js'
import {
	enumCaseNames,
	errorCodeName,
	facadeName,
	SchemaIndex,
	tagApiName,
	unionCaseNames,
} from './kotlin-schemas.js'
import {
	doubleLiteral,
	escapeIdentifier,
	escapePackageName,
	kdoc,
	stringLiteral,
} from './kotlin-syntax.js'
import { pluginKotlinNativeI18n } from './plugin-native-i18n.js'
import { pluginKotlinNativeUI } from './plugin-native-ui.js'

import { loadInput } from '@/input/load-input.js'
import { buildDocument } from '@/model/build-document.js'
import {
	enumCases,
	requestReached,
	requestShapes,
} from '@/model/derived-names.js'
import type {
	MoldaDocument,
	NamedSchema,
	Operation,
	Property,
	Schema,
} from '@/model/types.js'
import type { GeneratedFile, PluginContext } from '@/plugin/types.js'

const FIXTURES = path.resolve(import.meta.dirname, '../../../fixtures')
const PACKAGE = 'com.acme.api'
const DIRECTORY = 'android/com/acme/api'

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

function contextWith(warnings: string[] = []): PluginContext {
	return {
		logger: {
			info: () => undefined,
			warn: (message) => warnings.push(message),
		},
		output: '/tmp/molda-kotlin-test',
	}
}

async function generateWith(
	document: MoldaDocument,
	options: Partial<Parameters<typeof pluginKotlin>[0]> = {},
	warnings: string[] = [],
): Promise<GeneratedFile[]> {
	return pluginKotlin({
		output: 'android',
		packageName: PACKAGE,
		...options,
	}).generate(document, contextWith(warnings))
}

function fileOf(files: GeneratedFile[], name: string): string {
	const found = files.find((file) => file.path === `${DIRECTORY}/${name}.kt`)

	if (!found) {
		throw new Error(
			`No file ${name}.kt among ${files.map((file) => file.path).join(', ')}`,
		)
	}

	return found.content
}

function property(
	wireName: string,
	name: string,
	schema: Schema,
	flags: Partial<Property> = {},
): Property {
	return {
		name,
		readOnly: false,
		required: false,
		schema,
		wireName,
		writeOnly: false,
		...flags,
	}
}

function operation(
	overrides: Partial<Operation> & Pick<Operation, 'id'>,
): Operation {
	return {
		errorCodes: [],
		extensions: {},
		method: 'post',
		name: overrides.id,
		parameters: [],
		path: '/things',
		responses: [],
		success: undefined,
		successStatuses: [],
		tag: 'Thing',
		...overrides,
	}
}

/** A hand-made model, with the request shapes the builder would name. */
function documentOf(
	schemas: NamedSchema[],
	operations: Operation[] = [],
): MoldaDocument {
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
		servers: [
			'https://api.example.com',
		],
		tags: [
			{
				identifier: 'thing',
				name: 'Thing',
				typeName: 'ThingApi',
			},
		],
		title: 'Things',
		version: '1.0.0',
	}
}

describe('Kotlin names', () => {
	it('escapes hard keywords and leaves soft ones', () => {
		expect(escapeIdentifier('in')).toBe('`in`')
		expect(escapeIdentifier('object')).toBe('`object`')
		expect(escapeIdentifier('value')).toBe('value')
		expect(escapeIdentifier('data')).toBe('data')
		expect(escapePackageName('com.acme.in.api')).toBe('com.acme.`in`.api')
	})

	it('names enum cases by the model case with its first letter in capitals', () => {
		expect(
			enumCaseNames(
				enumCases([
					'console:profile.read',
					'unknown',
					'Serializer',
					'-',
					1,
					'a-b',
					'a_b',
				]),
			),
		).toEqual([
			'ConsoleProfileRead',
			'UnknownValue',
			'SerializerValue',
			'Value4',
			'Value1',
			'AB',
			'AB7',
		])
	})

	it('names union cases by the model variant with its first letter in capitals', () => {
		expect(
			unionCaseNames({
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
						name: 'variant2',
						schema: {
							format: 'double',
							kind: 'number',
						},
					},
				],
			}),
		).toEqual([
			'Cat',
			'Variant2',
		])
	})

	it('derives the API, error-code and facade names from the model', () => {
		expect(
			tagApiName({
				identifier: 'userProfile',
				name: 'user-profile',
				typeName: 'UserProfileApi',
			}),
		).toBe('UserProfileApi')
		expect(
			errorCodeName(
				operation({
					errorCodeType: {
						cases: [],
						labelNamespace: 'order',
						name: 'CreateOrderErrorCode',
					},
					id: 'create_order',
					name: 'createOrder',
				}),
			),
		).toBe('CreateOrderErrorCode')
		expect(
			facadeName({
				...documentOf([]),
				facadeName: 'AcmeConsoleApi',
			}),
		).toBe('AcmeConsoleApi')
		expect(facadeName(documentOf([]), 'CustomerApi')).toBe('CustomerApi')
	})
})

describe('Kotlin literals', () => {
	it('escapes a string so nothing in it is a template or ends it', () => {
		expect(stringLiteral('a "b" $c \\ \n')).toBe('"a \\"b\\" \\$c \\\\ \\n"')
		expect(stringLiteral('^[0-9]{4}$')).toBe('"^[0-9]{4}\\$"')
		expect(stringLiteral('\u0001')).toBe('"\\u0001"')
	})

	it('writes doubles with a decimal point', () => {
		expect(doubleLiteral(1)).toBe('1.0')
		expect(doubleLiteral(0.5)).toBe('0.5')
	})

	it('keeps a description from ending or opening a comment', () => {
		expect(
			kdoc(
				[
					'Ends */ here, opens /* there',
				],
				'',
			),
		).toBe('/**\n * Ends *&#47; here, opens /&#42; there\n */\n')
		expect(
			kdoc(
				[
					'',
				],
				'    ',
			),
		).toBe('')
	})
})

describe('KotlinFile', () => {
	it('qualifies a name the package or the scope shadows, and imports only what the body uses', () => {
		const file = new KotlinFile(
			PACKAGE,
			new Set([
				'Field',
				'String',
			]),
		)
		const field = file.use('com.turystack.molda.runtime.Field')
		const text = file.use('kotlin.String')
		const instant = file.use(
			'kotlinx.datetime.Instant',
			new Set([
				'Instant',
			]),
		)
		const unused = file.use('java.util.UUID')
		const source = file.render(
			`val a: ${field}\nval b: ${text}\nval c: ${instant}\n`,
		)

		expect(field).toBe('com.turystack.molda.runtime.Field')
		expect(text).toBe('kotlin.String')
		expect(instant).toBe('kotlinx.datetime.Instant')
		expect(unused).toBe('UUID')
		expect(source).not.toContain('import')
		expect(file.local('Pet')).toBe('Pet')
		expect(
			file.local(
				'Pet',
				new Set([
					'Pet',
				]),
			),
		).toBe('com.acme.api.Pet')
	})

	it('writes the header first and sorts the imports', () => {
		const file = new KotlinFile(PACKAGE, new Set())
		const body = `${file.use('kotlinx.serialization.Serializable')} ${file.use('com.turystack.molda.runtime.Field')} ${file.use('kotlin.Int')}`

		expect(file.render(body)).toBe(
			'// Generated by Molda — do not edit.\npackage com.acme.api\n\nimport com.turystack.molda.runtime.Field\nimport kotlinx.serialization.Serializable\n\nSerializable Field Int\n',
		)
	})
})

describe('pluginKotlin', () => {
	it('writes every file under <output>/<package path>, sorted, the same on every run', async () => {
		const document = await modelOf('cats.yaml')
		const first = await generateWith(document)
		const second = await generateWith(document)
		const paths = first.map((file) => file.path)

		expect(first).toEqual(second)
		expect(paths).toEqual(
			[
				...paths,
			].sort(),
		)
		expect(paths.every((file) => file.startsWith(`${DIRECTORY}/`))).toBe(true)
		expect(paths.map((file) => path.posix.basename(file))).toEqual([
			'Cat.kt',
			'CatValidation.kt',
			'CatsApi.kt',
			'Dog.kt',
			'DogBreed.kt',
			'DogValidation.kt',
			'Pet.kt',
			'PetApi.kt',
			'PetApiQueries.kt',
			'PetValidation.kt',
			'ProblemDetails.kt',
			'ProblemDetailsValidation.kt',
		])
	})

	it('writes wire names, scalars with their runtime serializers and the constraints of Cat', async () => {
		const files = await generateWith(await modelOf('cats.yaml'))
		const cat = fileOf(files, 'Cat')
		const rules = fileOf(files, 'CatValidation')

		expect(cat).toContain(
			'@SerialName("pet_type")\n    public val petType: String,',
		)
		expect(cat).toContain('public val hunts: Boolean = true,')
		expect(cat).toContain('public val birthDate: LocalDate? = null,')
		expect(cat).toContain(') : Validatable {')
		expect(rules).toContain(
			'context.string(this.name, "name", minLength = 2, maxLength = 40, pattern = "^[A-Za-z ]+\\$")',
		)
		expect(rules).toContain(
			'context.integer(this.lives, "lives", minimum = 1, maximum = 9)',
		)
		expect(rules).toContain(
			'context.array(this.nicknames, "nicknames", maxItems = 3)',
		)
	})

	it('writes Field for optional nullable request properties and @EncodeDefault(NEVER) with its opt-in', async () => {
		const files = await generateWith(await modelOf('edge-cases.yaml'))
		const body = fileOf(files, 'UpdateOrderBody')
		const order = fileOf(files, 'Order')

		expect(body).toContain('@file:OptIn(ExperimentalSerializationApi::class)')
		expect(body).toContain(
			'@EncodeDefault(EncodeDefault.Mode.NEVER)\n    @SerialName("note")\n    public val note: Field<String> = Field.Absent,',
		)
		expect(order).toContain(
			'@Serializable(with = InstantSerializer::class)\n    @SerialName("created_at")\n    public val createdAt: Instant,',
		)
		expect(order).toContain('@Serializable(with = UuidSerializer::class)')
		// Order is never sent: an optional nullable property is a plain nullable.
		expect(order).toContain('public val deliveryDate: LocalDate? = null,')
		expect(fileOf(files, 'Money')).toContain(
			'@Serializable(with = BigDecimalSerializer::class)',
		)
		expect(fileOf(files, 'OrderConflict')).toContain(
			'public typealias OrderConflict = Exception',
		)
		expect(fileOf(files, 'Priority')).toContain(
			'public fun resolved(): Priority = if (isKnown) this else Value1',
		)
	})

	it('holds format: byte as ByteArray in base64, as Swift holds it as Data', async () => {
		const files = await generateWith(await modelOf('edge-cases.yaml'))
		const attachment = fileOf(files, 'Attachment')

		expect(attachment).toContain(
			'@Serializable(with = Base64ByteArraySerializer::class)\n    @SerialName("content")\n    public val content: ByteArray? = null,',
		)
		expect(attachment).toContain('@Suppress("ArrayInDataClass")')
		// A ByteArray has no text rule: no string length is checked on its base64.
		expect(fileOf(files, 'AttachmentValidation')).not.toContain('content')
	})

	it('writes discriminated unions with the mapping values and open error codes', async () => {
		const files = await generateWith(await modelOf('edge-cases.yaml'))
		const payment = fileOf(files, 'Payment')
		const codes = fileOf(files, 'CreateOrderErrorCode')

		expect(payment).toContain(
			'UnionVariant<Payment, com.acme.api.CardPayment>(listOf("CardPayment"), com.acme.api.CardPayment.serializer(), ::CardPayment) { (it as? CardPayment)?.value },',
		)
		expect(payment).toContain('        "method",\n')
		expect(codes).toContain(
			'public data object OrderAlreadyPaid : CreateOrderErrorCode {',
		)
		expect(codes).toContain(
			'public fun of(exception: ApiException): CreateOrderErrorCode? = exception.code?.let(Serializer::fromRaw)',
		)
	})

	it('orders parameters path, required, body, optional, and sends a multipart body', async () => {
		const warnings: string[] = []
		const files = await generateWith(
			await modelOf('petstore.yaml'),
			{},
			warnings,
		)
		const api = fileOf(files, 'PetApi')

		expect(api).toContain(
			'public suspend fun uploadFile(\n        petId: Long,\n        body: ByteArray? = null,\n        additionalMetadata: String? = null,\n        timeout: Duration? = null,\n        progress: TransferProgressHandler? = null,\n    ): ApiResponse',
		)
		expect(api).toContain('import kotlin.time.Duration\n')
		expect(api).toContain('add("tags", tags)')
		expect(api).toContain(
			'if (apiKey != null) put("api_key", UrlEncoding.text(apiKey))',
		)
		expect(warnings).toEqual([])

		const edge = await generateWith(
			await modelOf('edge-cases.yaml'),
			{},
			warnings,
		)

		const upload = fileOf(edge, 'UploadApi')

		expect(upload).not.toContain('@Deprecated(level = DeprecationLevel.ERROR')
		expect(upload).toContain('MultipartFormData().apply {')
		expect(upload).toContain(
			'appendFile("file", checked.file, fileName = "file")',
		)
		expect(upload).toContain('append("caption", checked.caption)')
		expect(warnings).toEqual([])
		expect(fileOf(edge, 'OrderApi')).toContain('add("next_cursor", nextCursor)')
		expect(fileOf(edge, 'OrderApi')).toContain(
			'nextCursor: Field<String> = Field.Absent,',
		)
		// The path as the document writes it, for a log; only a path with parameters carries one.
		expect(upload).toContain(
			'/content",\n            pathTemplate = "/uploads/{attachment_id}/content",',
		)
		expect(fileOf(edge, 'OrderApi')).not.toContain('pathTemplate = "/orders",')
		expect(fileOf(edge, 'OrderApi')).toContain(
			'pathTemplate = "/orders/{order_id}",',
		)
	})

	it('names the facade from the title or the option and holds one property per tag', async () => {
		const console = await generateWith(await modelOf('turystack-console.json'))
		const facade = fileOf(console, 'AcmeConsoleApi')

		expect(facade).toContain(
			'public class AcmeConsoleApi(configuration: ClientConfiguration) {',
		)
		expect(facade).toContain(
			'public val invitation: InvitationApi = InvitationApi(httpClient)',
		)
		expect(facade).toContain('public val servers: List<String> = emptyList()')

		const named = await generateWith(await modelOf('cats.yaml'), {
			facade: 'PetsClient',
		})

		expect(fileOf(named, 'PetsClient')).toContain('public class PetsClient(')
	})

	it('drops the rules and Validatable with validation off', async () => {
		const files = await generateWith(await modelOf('cats.yaml'), {
			validation: false,
		})

		expect(files.some((file) => file.path.endsWith('Validation.kt'))).toBe(
			false,
		)
		expect(fileOf(files, 'Cat')).not.toContain('Validatable')
		expect(fileOf(files, 'PetApi')).toContain(
			'HttpBody.json(Pet.serializer(), body, httpClient.configuration.json)',
		)
	})

	it('lists the four plugins under their own names', () => {
		const options = {
			packageName: PACKAGE,
		}

		expect(
			[
				pluginKotlinTypes(options),
				pluginKotlinValidation(options),
				pluginKotlinClient(options),
				pluginKotlinQuery(options),
				pluginKotlin(options),
			].map((plugin) => plugin.name),
		).toEqual([
			'molda/kotlin-types',
			'molda/kotlin-validation',
			'molda/kotlin-client',
			'molda/kotlin-query',
			'molda/kotlin',
		])
	})

	it('drops the query helpers with query off', async () => {
		const files = await generateWith(await modelOf('cats.yaml'), {
			query: false,
		})

		expect(files.some((file) => file.path.endsWith('Queries.kt'))).toBe(false)
	})
})

describe('idempotency keys', () => {
	it('marks a POST with an Idempotency-Key header idempotent and sends the caller`s key or a new one', async () => {
		const files = await generateWith(await modelOf('edge-cases.yaml'))
		const order = fileOf(files, 'OrderApi')

		expect(order).toContain('    idempotencyKey: String? = null,\n')
		expect(order).toContain('isIdempotent = true,')
		expect(order).toContain(
			'put("idempotency-key", idempotencyKey ?: HttpRequest.newIdempotencyKey())',
		)
		expect(order).toContain(
			'is sent as `Idempotency-Key`, and null sends a key made once for this call',
		)
		// A POST without the header stays a write sent once.
		const cancel = order.slice(order.indexOf('fun postOrdersOrderIdCancel('))

		expect(cancel.slice(0, cancel.indexOf('\n\n'))).not.toContain(
			'isIdempotent',
		)

		const queries = fileOf(files, 'OrderApiQueries')

		expect(queries).toContain(
			'public fun OrderApi.createOrderMutation(\n    idempotencyKey: String? = null,',
		)
	})
})

describe('query helpers', () => {
	it('extends the tag API with a read, its pages and a write, keyed by wire names without headers', async () => {
		const files = await generateWith(await modelOf('edge-cases.yaml'))
		const order = fileOf(files, 'OrderApiQueries')

		expect(order).toContain('import com.turystack.molda.query.QueryRequest')
		expect(order).toContain(
			'public fun OrderApi.listOrdersQuery(\n    status: ListOrdersStatus? = null,\n    nextCursor: Field<String> = Field.Absent,\n): QueryRequest<ListOrdersResponse> =\n    QueryRequest(QueryKey(listOf("order", "listOrders"), mapOf("status" to status, "next_cursor" to nextCursor)), ListOrdersResponse.serializer()) { listOrders(status = status, nextCursor = nextCursor) }',
		)
		// The answer's serializer rides on the request, so a persisting QueryClient can keep it.
		expect(order).toContain('pageSerializer = ListOrdersResponse.serializer(),')
		expect(order).toContain(
			'QueryKey(listOf("order", "listOrders", "infinite"), mapOf("status" to status)),',
		)
		expect(order).toContain(
			'{ cursor -> listOrders(status = status, nextCursor = cursor?.let { Field.Value(it) } ?: Field.Absent) },',
		)
		expect(order).toContain('{ response -> response.nextCursor },')
		expect(order).toContain('{ response -> response.data },')
		expect(order).toContain(
			'public fun OrderApi.postOrdersOrderIdCancelMutation(\n    orderId: UUID,\n    xRequestId: String? = null,\n    invalidates: List<QueryKey> = listOf(QueryKey("order")),\n): MutationRequest<Unit, Unit> =\n    MutationRequest(invalidates) { postOrdersOrderIdCancel(orderId = orderId, xRequestId = xRequestId) }',
		)
		// The call inside a deprecated helper is the deprecated use: suppressed there, as warnings are errors.
		expect(order).toContain(
			'@Deprecated("Deprecated in the API document.")\n@Suppress("DEPRECATION")\npublic fun OrderApi.updateOrderMutation(',
		)
	})

	it('reads the next cursor through the cursor variant of a meta union', async () => {
		const files = await generateWith(await modelOf('turystack-console.json'))
		const role = fileOf(files, 'RoleApiQueries')

		expect(role).toContain(
			'{ response -> (response.meta as? PaginationMeta.Cursor)?.value?.nextCursor },',
		)
		expect(role).toContain(
			'): InfiniteQueryRequest<GetConsoleRolesResponse, Role> =',
		)
		expect(role).toContain(
			'public fun RoleApi.postConsoleRolesMutation(\n    invalidates: List<QueryKey> = listOf(QueryKey("role")),\n): MutationRequest<PostConsoleRolesBody, Role> =\n    MutationRequest(invalidates) { body -> postConsoleRoles(body = body) }',
		)
	})

	it('gives a write no helper it cannot send, and says so', async () => {
		const warnings: string[] = []
		const files = await pluginKotlinQuery({
			packageName: PACKAGE,
		}).generate(
			documentOf(
				[],
				[
					operation({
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
						id: 'saveThing',
					}),
				],
			),
			contextWith(warnings),
		)

		expect(files).toEqual([])
		expect(warnings).toEqual([
			'molda/kotlin-query: saveThing has no saveThingMutation: its function cannot be called (its multipart/form-data body is not an object)',
		])
	})

	it('refuses a helper named like an operation of its tag, with the message Swift gives', () => {
		const document = documentOf(
			[],
			[
				operation({
					id: 'saveThing',
					method: 'get',
				}),
				operation({
					id: 'saveThingQuery',
				}),
			],
		)

		expect(() =>
			pluginKotlinQuery({
				packageName: PACKAGE,
			}).generate(document, contextWith()),
		).toThrow(
			'the operation saveThingQuery and the query helper of saveThing would both be ThingApi.saveThingQuery; rename one operation',
		)
	})
})

describe('request shapes', () => {
	const account: NamedSchema = {
		name: 'Account',
		schema: {
			kind: 'object',
			properties: [
				property(
					'account_id',
					'accountId',
					{
						format: 'uuid',
						kind: 'string',
					},
					{
						readOnly: true,
						required: true,
					},
				),
				property(
					'password',
					'password',
					{
						kind: 'string',
						minLength: 8,
					},
					{
						required: true,
						writeOnly: true,
					},
				),
				property('in', 'in', {
					kind: 'string',
					nullable: true,
				}),
			],
		},
	}
	const profile: NamedSchema = {
		name: 'Profile',
		schema: {
			kind: 'object',
			properties: [
				property(
					'owner',
					'owner',
					{
						kind: 'ref',
						name: 'Account',
					},
					{
						required: true,
					},
				),
			],
		},
	}
	const replaceProfile = operation({
		body: {
			contentType: 'json',
			mediaType: 'application/json',
			required: true,
			schema: {
				kind: 'ref',
				name: 'Profile',
			},
		},
		id: 'replaceProfile',
		method: 'put',
		path: '/profiles/{profile_id}',
	})
	const document = documentOf(
		[
			account,
			profile,
		],
		[
			replaceProfile,
		],
	)

	it('gives a request shape to a sent schema with readOnly or required writeOnly properties, and to what holds one', () => {
		const index = new SchemaIndex(document)

		expect(
			[
				...index.requestSchemas,
			].sort(),
		).toEqual([
			'Account',
			'Profile',
		])
		expect(
			[
				...index.requestVariants,
			].sort(),
		).toEqual([
			'Account',
			'Profile',
		])
		expect(index.className('Account', 'request')).toBe('AccountRequest')
		expect(index.className('Account', 'response')).toBe('Account')
	})

	it('writes the server shape and the client shape', async () => {
		const files = await generateWith(document)
		const server = fileOf(files, 'Account')
		const client = fileOf(files, 'AccountRequest')

		expect(server).toContain('public val accountId: UUID,')
		expect(server).toContain('public val password: String? = null,')
		expect(server).toContain('public val `in`: String? = null,')
		expect(client).not.toContain('accountId')
		expect(client).toContain('public val password: String,')
		expect(client).toContain('public val `in`: Field<String> = Field.Absent,')
		expect(fileOf(files, 'ProfileRequest')).toContain(
			'public val owner: AccountRequest,',
		)
		expect(fileOf(files, 'AccountRequestValidation')).toContain(
			'context.string(this.password, "password", minLength = 8)',
		)
		expect(fileOf(files, 'ThingApi')).toContain('body: ProfileRequest,')
	})

	it('refuses a request shape whose name a schema already has', () => {
		const taken = documentOf(
			[
				account,
				profile,
				{
					name: 'AccountRequest',
					schema: {
						kind: 'string',
					},
				},
			],
			[
				replaceProfile,
			],
		)

		expect(() =>
			pluginKotlinTypes({
				packageName: PACKAGE,
			}).generate(taken, contextWith()),
		).toThrow(
			'the schema AccountRequest and the request shape of Account would both be the type AccountRequest; rename one of them',
		)
	})

	it("refuses a facade option named like a schema with the model's message, as Swift does", () => {
		expect(() =>
			pluginKotlinTypes({
				facade: 'Account',
				packageName: PACKAGE,
			}).generate(document, contextWith()),
		).toThrow(
			'the schema Account and the client facade Account would both be the type Account; rename one of them',
		)
	})

	it('refuses a package name that is not one', () => {
		expect(() =>
			pluginKotlinTypes({
				packageName: 'com.acme-api',
			}).generate(document, contextWith()),
		).toThrow('is not a Kotlin package name')
	})
})

describe('parity.yaml', () => {
	it('keeps a decimal string as a string, writes a required null and leaves an absent optional out', async () => {
		const invoice = fileOf(
			await generateWith(await modelOf('parity.yaml')),
			'Invoice',
		)

		expect(invoice).toContain(
			'@Serializable(with = BigDecimalStringSerializer::class)\n    @SerialName("amount")\n    public val amount: BigDecimal,',
		)
		expect(invoice).toContain(
			'    @SerialName("assignee")\n    public val assignee: String?,',
		)
		expect(invoice).toContain(
			'@EncodeDefault(EncodeDefault.Mode.NEVER)\n    @SerialName("memo")\n    public val memo: String? = null,',
		)
		expect(invoice).toContain('public val currency: String = "BRL",')
	})

	it('takes every documented 2xx as success, picks inline variants and encodes both form bodies', async () => {
		const files = await generateWith(await modelOf('parity.yaml'))

		expect(fileOf(files, 'InvoiceApi')).toContain('setOf(200, 201),')
		expect(fileOf(files, 'Event')).toContain(
			'UnionVariant<Event, EventVariant2>(listOf("paid", "refunded"), EventVariant2.serializer(), ::Variant2)',
		)
		expect(fileOf(files, 'SessionApi')).toContain(
			'FormUrlEncodedBody().apply {\n                    append("user_name", checked.userName)',
		)
		expect(fileOf(files, 'InvoiceApi')).toContain(
			'appendJson("metadata", checked.metadata?.let { httpClient.configuration.json.encodeToJsonElement(UploadReceiptBodyMetadata.serializer(), it) })',
		)
		expect(fileOf(files, 'ParityApi')).toContain(
			'public class ParityApi(configuration: ClientConfiguration) {',
		)
		expect(fileOf(files, 'InvoiceStatus')).toContain(
			'public data object RawValueValue : InvoiceStatus {',
		)
	})
})

describe('labels, native-ui options and progress', () => {
	it('gives every enum value its label key, an error-code enum included, and every enum a companion', async () => {
		const files = await generateWith(await modelOf('edge-cases.yaml'))
		const status = fileOf(files, 'OrderStatus')

		expect(status).toContain(
			'override val labelKey: String = "order.enums.OrderStatus.shipped"',
		)
		expect(status).toContain('    public companion object\n')
		expect(fileOf(files, 'CreateOrderErrorCode')).toContain(
			'override val labelKey: String = "order.enums.CreateOrderErrorCode.orderLimitReached"',
		)
	})

	it('writes the native-ui options only with nativeUI on, from the enum companion', async () => {
		const document = await modelOf('edge-cases.yaml')

		expect(
			(await generateWith(document)).some((file) =>
				file.path.includes('/options/'),
			),
		).toBe(false)

		const files = await generateWith(document, {
			nativeUI: true,
		})
		const priority = fileOf(files, 'options/PriorityOptions')

		expect(priority).toContain(
			'EnumOption("2", "order.enums.Priority.value2", Priority.Value2),',
		)
		expect(priority).toContain(
			'public fun Priority.Companion.fromOptionId(id: String): Priority? = Priority.Serializer.fromOptionId(id)',
		)
		expect(priority).not.toContain('nativeui')
		expect(
			files
				.filter((file) => file.path.includes('/options/'))
				.map((file) => file.path),
		).toEqual(
			(
				await pluginKotlinNativeUI({
					output: 'android',
					packageName: PACKAGE,
				}).generate(document, contextWith())
			).map((file) => file.path),
		)
	})

	it('gives a progress handler to the operations that move a file, and only to them', async () => {
		const upload = fileOf(
			await generateWith(await modelOf('edge-cases.yaml')),
			'UploadApi',
		)

		expect(upload).toContain(
			'timeout: Duration? = null,\n        progress: TransferProgressHandler? = null,',
		)
		expect(upload).toContain('            progress = progress,')
		expect(upload).toContain('            timeout = timeout,')
		const order = fileOf(
			await generateWith(await modelOf('edge-cases.yaml')),
			'OrderApi',
		)

		expect(order).not.toContain('progress')
		expect(order).not.toContain('timeout')
	})

	it('names the timeout after the operation’s parameters, and spells Duration out when a schema takes the name', async () => {
		const invoice = fileOf(
			await generateWith(await modelOf('parity.yaml')),
			'InvoiceApi',
		)

		expect(invoice).toContain(
			'transferTimeout: Duration? = null,\n        transferProgress: TransferProgressHandler? = null,',
		)
		expect(invoice).toContain('            timeout = transferTimeout,')

		const document = await modelOf('edge-cases.yaml')
		const upload = fileOf(
			await generateWith({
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
			}),
			'UploadApi',
		)

		expect(upload).toContain('timeout: kotlin.time.Duration? = null,')
		expect(upload).not.toContain('import kotlin.time.Duration')
	})

	it('writes the words through native-i18n only with nativeI18n on, and imports nativei18n only there', async () => {
		const document = await modelOf('edge-cases.yaml')

		expect(
			(
				await generateWith(document, {
					nativeUI: true,
				})
			).some((file) => file.content.includes('nativei18n')),
		).toBe(false)

		const files = await generateWith(document, {
			nativeI18n: true,
		})
		const words = files.filter((file) => file.path.includes('/words/'))

		expect(words.map((file) => file.path)).toEqual(
			(
				await pluginKotlinNativeI18n({
					output: 'android',
					packageName: PACKAGE,
				}).generate(document, contextWith([]))
			).map((file) => file.path),
		)
		expect(
			files
				.filter((file) => file.content.includes('com.turystack.nativei18n'))
				.map((file) => file.path),
		).toEqual(words.map((file) => file.path))

		const status = fileOf(files, 'words/OrderStatusWords')

		expect(status).toContain(
			'public val OrderStatus.label: String get() = label(TuryWords.current::text)',
		)
		expect(status).toContain(
			'public val EnumOption<OrderStatus>.label: String get() = value.label',
		)
		expect(fileOf(files, 'words/CreateOrderErrorCodeWords')).toContain(
			'public val CreateOrderErrorCode.label: String',
		)
		expect(fileOf(files, 'words/ValidationIssueWords')).toContain(
			'public val ValidationIssue.message: String get() = TuryWords.current.text("transfer.rowError.$messageKey") ?: messageKey',
		)
		expect(
			fileOf(
				await generateWith(await modelOf('parity.yaml'), {
					nativeI18n: true,
				}),
				'words/InvoiceChannelWords',
			),
		).toContain('@file:Suppress("DEPRECATION")\n')
	})

	it('suppresses deprecation in a file that names a deprecated schema, and nowhere else', async () => {
		const files = await generateWith(await modelOf('parity.yaml'), {
			nativeUI: true,
		})

		expect(fileOf(files, 'Invoice')).toContain(
			'@file:Suppress("DEPRECATION")\n',
		)
		expect(fileOf(files, 'options/InvoiceChannelOptions')).toContain(
			'@file:Suppress("DEPRECATION")\n',
		)
		expect(fileOf(files, 'InvoiceStatus')).not.toContain('Suppress')
	})
})
