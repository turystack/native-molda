/**
 * The neutral model: what every platform plugin reads instead of the OpenAPI
 * document. The builder owns every decision that must come out the same on
 * iOS and Android (names, nullability, flattening, error codes), so a plugin
 * only translates it into its own language.
 */

/** The whole API, sorted so the same document always yields the same model. */
export type MoldaDocument = {
	/** `info.title`. */
	title: string
	/** `info.version`. */
	version: string
	/** `servers[].url`, in document order; variables stay as `{name}`. */
	servers: string[]
	/** Every schema with a name: the components plus the named inline ones, sorted by name. */
	schemas: NamedSchema[]
	/** Sorted by tag, then id. */
	operations: Operation[]
	/** The tags the operations use, sorted by name. */
	tags: Tag[]
	/** The client facade's default type name: the title in PascalCase plus `Api` (`Acme · console` → `AcmeConsoleApi`); a plugin option may override it. */
	facadeName: string
}

/** A tag is a namespace on the client: `api.pet.createPet()`. */
export type Tag = {
	/** As in the document: `Pet`, `user-profile`, or `default` for an untagged operation. */
	name: string
	/** camelCase of the name: `pet`, `userProfile`. */
	identifier: string
	/** The type holding the tag's operations: `PetApi`, `UserProfileApi`. */
	typeName: string
	description?: string
}

/**
 * A schema the plugins declare as a type of its own. Only schemas some
 * operation reaches are listed. `nullable` and `default` of an inline schema
 * live on the `ref` that uses it; a component keeps its own on `schema`, so a
 * plugin reads both the reference and the target.
 */
export type NamedSchema = {
	/** PascalCase and unique: a component's own name, or one derived from where an inline schema sits. */
	name: string
	schema: Schema
	/**
	 * `<Name>Request`, when the client sends a shape of its own: a request body
	 * reaches the schema and it has a readOnly or a required writeOnly
	 * property, or its request side refers to a schema with a request shape.
	 */
	requestName?: string
	/**
	 * `true` when a request body reaches the schema: through references,
	 * items, map values, union variants and properties that are not readOnly.
	 * Absent means no request sends it. A plugin makes an optional nullable
	 * property of a sent shape a `Field`, so absent and `null` stay apart.
	 */
	reachedByRequest?: boolean
	/**
	 * An enum's i18n namespace: the identifier of the tag of the first
	 * operation (tag, then id) that reaches it. Its cases' label keys are
	 * `<labelNamespace>.enums.<name>.<case>` (`src/model/labels.ts`). Absent
	 * on every other kind.
	 */
	labelNamespace?: string
	description?: string
	deprecated?: boolean
}

export type StringFormat =
	| 'date'
	| 'date-time'
	| 'uuid'
	| 'uri'
	| 'email'
	| 'byte'
	| 'binary'
	| 'decimal'
	| 'duration'
	| 'ipv4'
	| 'ipv6'

/** What every schema can carry, whatever its kind. */
export type SchemaAnnotations = {
	/** `null` is a valid value: 3.0 `nullable`, 3.1 `type: [x, 'null']`, or a `null` branch of a union. */
	nullable?: boolean
	/** The document's `default`, as written. */
	default?: unknown
	description?: string
	deprecated?: boolean
}

export type StringSchema = {
	kind: 'string'
	/** Only the formats a platform maps to a type or a check; any other is dropped. */
	format?: StringFormat
	minLength?: number
	maxLength?: number
	/** An ECMAScript regular expression, as written in the document. */
	pattern?: string
}

/** Numeric bounds; 3.0's boolean `exclusiveMinimum` is already turned into the 3.1 number form. */
export type NumericBounds = {
	minimum?: number
	maximum?: number
	exclusiveMinimum?: number
	exclusiveMaximum?: number
	multipleOf?: number
}

export type IntegerSchema = {
	kind: 'integer'
	/** `int64` when the document names no format, so no value overflows. */
	format: 'int32' | 'int64'
} & NumericBounds

export type NumberSchema = {
	kind: 'number'
	/** `double` when the document names no format. */
	format: 'float' | 'double' | 'decimal'
} & NumericBounds

export type BooleanSchema = {
	kind: 'boolean'
}

/**
 * Always open: platforms add an `unknown` case carrying the raw value, so a
 * value the server adds later decodes instead of failing.
 */
export type EnumSchema = {
	kind: 'enum'
	valueType: 'string' | 'integer'
	/** In document order, without `null` (that is `nullable`). */
	values: (string | number)[]
	/** One per value, in the same order: the value and its case name. */
	cases: EnumCase[]
	/** `x-fallback`: the value an unknown one is read as; always one of `values`. */
	fallback?: string | number
}

export type ArraySchema = {
	kind: 'array'
	items: Schema
	minItems?: number
	maxItems?: number
	uniqueItems?: boolean
}

/**
 * One enum value and its case name: the camelCase base every platform only
 * re-cases (Swift `available`, Kotlin `Available`). A name that would open with
 * a digit gets `value` in front (`1` → `value1`, `-1` → `valueMinus1`); a
 * value with no letter or digit is `value<position>`; a name an open enum
 * already uses (`unknown`, `fallback`, `rawValue`, `raw`, `isKnown`,
 * `resolved`, `knownCases`, `knownRawValues`, `serializer`, `companion`,
 * `labelKey`, `label`, `option`, `options`) gets
 * `Value` after it until it is free (`raw` → `rawValueValue`); a name an
 * earlier value took gets its 1-based position after it (`aB`, `aB2`).
 */
export type EnumCase = {
	value: string | number
	name: string
}

/** An object whose keys are data (`additionalProperties`), not fields. */
export type MapSchema = {
	kind: 'map'
	values: Schema
}

export type ObjectSchema = {
	kind: 'object'
	/** In document order; `allOf` members contribute theirs in member order. */
	properties: Property[]
}

/**
 * `oneOf` / `anyOf`. A discriminated union is open like an enum: platforms
 * keep an `unknown` case for a discriminator value they do not know.
 */
export type UnionSchema = {
	kind: 'union'
	/** In document order, without the `null` branch (that is `nullable`). */
	variants: UnionVariant[]
	discriminator?: Discriminator
}

/**
 * One variant of a union and its case name, the camelCase base every platform
 * only re-cases: a reference is its schema's name without the union's name in
 * front when the rest opens a word (`PetCat` in `Pet` → `cat`,
 * `PaymentVariant1` in `Payment` → `variant1`, `Cat` → `cat`); any other
 * variant is `variant<position>`. `unknown`, `serializer` and `companion` get
 * `Value` after them; a name an earlier variant took gets its 1-based position
 * after it.
 */
export type UnionVariant = {
	name: string
	schema: Schema
}

export type Discriminator = {
	/** The wire name of the property that tells the variants apart. */
	property: string
	/**
	 * In document order: the explicit mapping, then each referenced variant it
	 * leaves out by its component name, then each inline variant by the
	 * `const` or `enum` values of its own discriminator property.
	 */
	mapping: DiscriminatorMapping[]
}

export type DiscriminatorMapping = {
	/** The value on the wire. */
	value: string
	/** The `NamedSchema.name` the value selects. */
	schema: string
}

/** Points at a `NamedSchema` by its name. */
export type ReferenceSchema = {
	kind: 'ref'
	name: string
}

/** Anything goes: no `type`, an empty schema, or a shape Molda does not model. */
export type UnknownSchema = {
	kind: 'unknown'
}

export type Schema = (
	| StringSchema
	| IntegerSchema
	| NumberSchema
	| BooleanSchema
	| EnumSchema
	| ArraySchema
	| MapSchema
	| ObjectSchema
	| UnionSchema
	| ReferenceSchema
	| UnknownSchema
) &
	SchemaAnnotations

export type SchemaKind = Schema['kind']

export type Property = {
	/** As on the wire: `birth_date`. */
	wireName: string
	/** The identifier: `birthDate` (camelCase, never abbreviated); reserved words are escaped by the plugin. */
	name: string
	/** Listed in `required`: an optional property may be absent from the payload. */
	required: boolean
	/** Sent by the server only: a request may omit it. */
	readOnly: boolean
	/** Sent by the client only: a response may omit it. */
	writeOnly: boolean
	schema: Schema
}

export type HttpMethod = 'get' | 'post' | 'put' | 'patch' | 'delete'

export type ParameterLocation = 'path' | 'query' | 'header'

export type Parameter = {
	location: ParameterLocation
	wireName: string
	/** camelCase of the wire name, unique inside the operation. */
	name: string
	/** Always true for a path parameter. */
	required: boolean
	schema: Schema
}

/**
 * How the body travels: `json` (`application/json`, `*+json`), `multipart`
 * (`multipart/form-data`), `form` (`application/x-www-form-urlencoded`), or
 * `binary` (raw bytes: `application/octet-stream` and any other media type).
 * `binary` goes beyond ARCHITECTURE.md, which names only the first three.
 */
export type BodyContentType = 'json' | 'multipart' | 'form' | 'binary'

export type RequestBody = {
	contentType: BodyContentType
	/** The media type the request declares: `application/json`, `multipart/form-data`. */
	mediaType: string
	required: boolean
	schema: Schema
}

export type Response = {
	/** The HTTP status, or `default` for the catch-all; a range (`4XX`) is refused by the builder. */
	status: number | 'default'
	/** The media type of the body, preferring JSON; absent when the response has no body. */
	contentType?: string
	/** Absent when the response has no body. */
	schema?: Schema
}

/**
 * One step from a page to a value inside it: a property of the named object
 * `schema` (by wire name), or the case `variant` (`UnionVariant.name`) of the
 * named union `schema`, which holds the next step.
 */
export type PaginationStep =
	| {
			kind: 'property'
			schema: string
			wireName: string
	  }
	| {
			kind: 'variant'
			schema: string
			variant: string
	  }

/** What the builder resolves from `x-pagination`, so both platforms walk the same path. */
export type ResolvedPagination = {
	/** The query parameter (`Parameter.name`) the cursor is sent in: the one whose wire name is `cursor`. */
	cursorParameter: string
	/** From the success body to the page's items: one property step. */
	itemsPath: PaginationStep[]
	/**
	 * From the success body to the next cursor: the body's own property named
	 * like the cursor, else that property inside one of its properties (an
	 * object, or the one union variant carrying it): `meta` → `variant2` →
	 * `next_cursor`.
	 */
	nextCursorPath: PaginationStep[]
}

/** `x-pagination`: how to walk a cursor-paginated list. */
export type Pagination = {
	mode: 'cursor'
	/** The wire name of the success-body property holding the page's items. */
	items: string
	/** The wire name of the cursor, as the document's extension writes it: the query parameter and the page property. */
	cursor: string
} & ResolvedPagination

export type Operation = {
	/** Unique: the `operationId`, else `<method>_<path>` with every non-alphanumeric run as `_`. */
	id: string
	/** The camelCase function name inside its tag: `get_console_roles` → `getConsoleRoles`. */
	name: string
	/** The first tag, else `default`. */
	tag: string
	method: HttpMethod
	/** As in the document: `/api/v1/console/roles/{role_id}`. */
	path: string
	summary?: string
	description?: string
	deprecated?: boolean
	/** Path-level ones first, then the operation's own (which override a path-level one); cookie parameters are left out. */
	parameters: Parameter[]
	body?: RequestBody
	/** Every documented status, ascending, `default` last. */
	responses: Response[]
	/** The lowest 2xx response: the one whose body the call returns. */
	success: Response | undefined
	/** Every documented 2xx status, ascending: what the client takes as an answer besides any other 2xx. Never a 3xx. */
	successStatuses: number[]
	/** The catalogue codes the document declares for this operation, sorted: from `allOf` code enums and `x-error-codes`. */
	errorCodes: string[]
	/** The open enum of `errorCodes`, when there is any: `<Operation>ErrorCode` and its cases. */
	errorCodeType?: ErrorCodeType
	pagination?: Pagination
	/**
	 * The `Idempotency-Key` header the operation declares (the name matched in any case), when it
	 * declares one: the request may then be sent twice, so the client marks it idempotent and a
	 * retry sends it again with the same key.
	 */
	idempotencyKey?: IdempotencyKey
	/** Every other `x-*` of the operation (`x-impact`, `x-can`), keys sorted. */
	extensions: Record<string, unknown>
}

/** How an operation's `Idempotency-Key` header is filled. */
export type IdempotencyKey = {
	/** The header parameter (`Parameter.name`): `idempotencyKey`. */
	parameter: string
	/**
	 * The client makes a key when the caller gives none: the header is a plain, non-nullable
	 * string, so the builder makes the parameter optional and the generated call writes a new UUID
	 * in its place, once per call (every retry of the call carries it). Any other shape (a format,
	 * a nullable string) is the caller's to fill.
	 */
	generated: boolean
}

/**
 * Whether sending the operation twice is safe: GET, PUT and DELETE by their method, any other
 * method when it declares an `Idempotency-Key` header. The client marks such a request
 * `isIdempotent`, so `RetryMiddleware` may send it again.
 */
export function isIdempotentOperation(operation: Operation): boolean {
	return (
		operation.method === 'get' ||
		operation.method === 'put' ||
		operation.method === 'delete' ||
		operation.idempotencyKey !== undefined
	)
}

/** `createOrder`'s catalogue codes as a type: `CreateOrderErrorCode`, one case per code. */
export type ErrorCodeType = {
	name: string
	cases: EnumCase[]
	/** The identifier of the operation's tag: its label keys are `<labelNamespace>.enums.<name>.<case>`. */
	labelNamespace: string
}
