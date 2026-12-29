import { escapeIdentifier, isReservedWord, stringLiteral } from './naming.js'

import { declaredTypeNames } from '@/model/derived-names.js'
import type {
	EnumSchema,
	MoldaDocument,
	NamedSchema,
	Operation,
	Property,
	Schema,
	Tag,
	UnionSchema,
} from '@/model/types.js'

/**
 * Which shape of a schema a position needs. `full` is every property, as a
 * response carries it; `request` drops `readOnly` properties, as a request
 * body sends it. Only schemas with a `<Name>Request` declaration differ.
 */
export type Side = 'full' | 'request'

/** Where every name the generated code uses comes from, so a schema named `Date` cannot hide Foundation's. */
const BUILTIN_MODULES: Record<string, string> = {
	Array: 'Swift',
	Base64Format: 'MoldaRuntime',
	Bool: 'Swift',
	CalendarDate: 'MoldaRuntime',
	ClientConfiguration: 'MoldaRuntime',
	Codable: 'Swift',
	CodingKey: 'Swift',
	CustomStringConvertible: 'Swift',
	Data: 'Foundation',
	Date: 'Foundation',
	DateTimeFormat: 'MoldaRuntime',
	Decimal: 'Foundation',
	DecimalFormat: 'MoldaRuntime',
	DecimalStringFormat: 'MoldaRuntime',
	Decoder: 'Swift',
	Dictionary: 'Swift',
	Double: 'Swift',
	Duration: 'Swift',
	Encoder: 'Swift',
	EnumOption: 'MoldaRuntime',
	EnumOptions: 'MoldaRuntime',
	Field: 'MoldaRuntime',
	Float: 'Swift',
	FormURLEncodedBody: 'MoldaRuntime',
	Hashable: 'Swift',
	HTTPClient: 'MoldaRuntime',
	HTTPRequest: 'MoldaRuntime',
	InfiniteQueryRequest: 'MoldaQuery',
	Int: 'Swift',
	Int32: 'Swift',
	Int64: 'Swift',
	JSONEncoder: 'Foundation',
	JSONValue: 'MoldaRuntime',
	MoldaError: 'MoldaRuntime',
	MoldaJSON: 'MoldaRuntime',
	MultipartFormData: 'MoldaRuntime',
	MutationRequest: 'MoldaQuery',
	OpenEnum: 'MoldaRuntime',
	OpenEnumLabel: 'MoldaRuntime',
	QueryKey: 'MoldaQuery',
	QueryRequest: 'MoldaQuery',
	Sendable: 'Swift',
	String: 'Swift',
	TransferProgressHandler: 'MoldaRuntime',
	TuryWords: 'NativeI18n',
	UUID: 'Foundation',
	UUIDFormat: 'MoldaRuntime',
	Validatable: 'MoldaRuntime',
	Validation: 'MoldaRuntime',
	ValidationContext: 'MoldaRuntime',
	ValidationIssue: 'MoldaRuntime',
	Void: 'Swift',
	WireFormatted: 'MoldaRuntime',
}

/** A schema followed through its references, with what the chain says about it. */
export type Resolved = {
	/** The first schema on the chain that is not a reference. */
	target: Schema
	/** The named schema `target` belongs to, when the chain went through one. */
	owner: NamedSchema | undefined
	/** The Swift name the chain starts at (a reference's own name), when there is a reference. */
	referenceName: string | undefined
	/** Whether any link of the chain allows `null`. */
	nullable: boolean
	/** The first `default` on the chain, outermost first. */
	default: unknown
	hasDefault: boolean
	description: string | undefined
	deprecated: boolean
}

/**
 * How a value crosses JSON. Most types are their own `Codable`; a date-time,
 * a decimal and a UUID go through a runtime `WireFormat`, so an array of them
 * travels as `[WireFormatted<DateTimeFormat>]` and is mapped to `[Date]`.
 */
export type Coding = {
	/** The Swift type the app sees: `[Date]`. */
	valueType: string
	/** The `Codable` type on the wire: `[WireFormatted<DateTimeFormat>]`; the same as `valueType` when nothing is formatted. */
	wireType: string
	/** The runtime format of the value itself (not its elements): `DateTimeFormat`. */
	format: string | undefined
	/** Whether anything inside needs a format, so the wire type differs from the value type. */
	formatted: boolean
	/** The value from a wire expression. */
	toValue(expression: string): string
	/** The wire value from a value expression. */
	toWire(expression: string): string
}

export type Representation =
	/** Always there: `var name: String`. */
	| 'value'
	/** May be missing or `null`: `var nickname: String?`. */
	| 'optional'
	/** Optional and nullable in a request: `var note: Field<String>`, absent and `null` apart. */
	| 'field'

/** One property as a declaration writes it. */
export type PropertyPlan = {
	property: Property
	/** The escaped identifier: `` `default` ``, `birthDate`. */
	identifier: string
	/**
	 * The stored property generated code reads and writes. It is the identifier,
	 * except for a deprecated property: the public one is then a deprecated
	 * computed property over `_<name>`, so the coding and validation code the
	 * module itself runs raises no deprecation warning.
	 */
	storage: string
	wireName: string
	resolved: Resolved
	coding: Coding
	representation: Representation
	/** Whether the key must be on the wire (a required `null` is written as `null`). */
	required: boolean
	nullable: boolean
	/** The Swift literal applied when the key is missing. */
	defaultLiteral: string | undefined
	/** The declared type: `String`, `Int64?`, `Field<String>`. */
	declaredType: string
	description: string | undefined
	deprecated: boolean
}

/** One struct, enum or alias the types plugin declares. */
export type Declaration = {
	/** The Swift type name: `Cat`, `OrderRequest`. */
	typeName: string
	named: NamedSchema
	side: Side
}

/**
 * Everything the three Swift plugins agree on, worked out once from the
 * model: which names exist, which schemas a request reaches, and how each
 * schema becomes a Swift type. Every name comes from the model
 * (`NamedSchema.requestName`, `Tag.typeName`, `Operation.errorCodeType`,
 * enum and union case names); this only escapes Swift keywords.
 *
 * The readOnly / writeOnly rule:
 *
 * - `<Name>` is the whole schema, as the server sends it. A `writeOnly`
 *   property is optional in it, since a response may leave it out.
 * - `<Name>Request` is declared when the model gives the schema a request
 *   shape. It leaves the `readOnly` properties out, keeps the `writeOnly` ones
 *   as declared and refers to the request shapes; a request body uses it
 *   instead of `<Name>`.
 * - A property that is optional and nullable is a `Field` (absent and `null`
 *   apart) in every shape a request uses; a shape only responses use reads it
 *   as a plain optional.
 */
export class SwiftContext {
	readonly document: MoldaDocument
	readonly module: string
	/** The client facade's type name: the plugin option, else the model's `facadeName`. */
	readonly facade: string
	readonly schemas: Map<string, NamedSchema>
	/** Named schemas a request body reaches: the model's `NamedSchema.reachedByRequest`. */
	readonly requestReached: Set<string>
	/** Named schemas that get a `<Name>Request`. */
	readonly requestVariants: Set<string>
	/** Every top-level type the module declares. */
	readonly declaredTypeNames: Set<string>

	constructor(document: MoldaDocument, module: string, facade?: string) {
		this.document = document
		this.module = module
		this.facade = facade ?? document.facadeName
		this.schemas = new Map(
			document.schemas.map((named) => [
				named.name,
				named,
			]),
		)
		this.requestReached = new Set(
			document.schemas
				.filter((named) => named.reachedByRequest === true)
				.map((named) => named.name),
		)
		this.requestVariants = new Set(
			document.schemas
				.filter((named) => named.requestName !== undefined)
				.map((named) => named.name),
		)
		this.declaredTypeNames = this.collectTypeNames()
	}

	// MARK: Names

	/** `Date`, or `Foundation.Date` when the module declares a `Date` of its own. */
	builtin(name: string): string {
		const module = BUILTIN_MODULES[name]

		if (module && this.declaredTypeNames.has(name)) {
			return `${module}.${name}`
		}

		return name
	}

	/** The Swift name of a named schema in a shape: `Order` or `OrderRequest`. */
	typeName(name: string, side: Side): string {
		const requestName = this.schemas.get(name)?.requestName

		return side === 'request' && requestName !== undefined ? requestName : name
	}

	/** The struct holding a tag's operations: the model's `PetApi`. */
	tagTypeName(tag: Tag): string {
		return tag.typeName
	}

	/** The model's `CreateOrderErrorCode`. */
	errorCodeTypeName(operation: Operation): string {
		const name = operation.errorCodeType?.name

		if (name === undefined) {
			throw new Error(`${operation.id} declares no error codes`)
		}

		return name
	}

	/** Every declaration of the types plugin, sorted by type name. */
	declarations(): Declaration[] {
		const declarations: Declaration[] = []

		for (const named of this.document.schemas) {
			declarations.push({
				named,
				side: 'full',
				typeName: named.name,
			})

			if (named.requestName !== undefined) {
				declarations.push({
					named,
					side: 'request',
					typeName: named.requestName,
				})
			}
		}

		return declarations.sort((left, right) =>
			left.typeName < right.typeName
				? -1
				: left.typeName > right.typeName
					? 1
					: 0,
		)
	}

	named(name: string): NamedSchema {
		const named = this.schemas.get(name)

		if (!named) {
			throw new Error(
				`The model refers to a schema named ${name} it does not declare`,
			)
		}

		return named
	}

	// MARK: Resolving

	/** Follows `schema` through its references. */
	resolve(schema: Schema): Resolved {
		let current: Schema = schema
		let owner: NamedSchema | undefined
		let nullable = false
		let hasDefault = false
		let defaultValue: unknown
		let description: string | undefined
		let deprecated = false
		const referenceName = schema.kind === 'ref' ? schema.name : undefined
		const visited = new Set<string>()

		for (;;) {
			nullable ||= current.nullable === true
			deprecated ||= current.deprecated === true
			description ??= current.description

			if (!hasDefault && current.default !== undefined) {
				hasDefault = true
				defaultValue = current.default
			}

			if (current.kind !== 'ref') {
				break
			}

			if (visited.has(current.name)) {
				throw new Error(
					`The schema ${current.name} refers to itself only through references`,
				)
			}

			visited.add(current.name)
			owner = this.named(current.name)
			description ??= owner.description
			deprecated ||= owner.deprecated === true
			current = owner.schema
		}

		return {
			default: defaultValue,
			deprecated,
			description,
			hasDefault,
			nullable,
			owner,
			referenceName,
			target: current,
		}
	}

	/** Whether the Swift type of `schema` is a nominal type of the module (a struct, an open enum, a union). */
	isNominal(schema: Schema): boolean {
		const resolved = this.resolve(schema)

		return (
			resolved.owner !== undefined &&
			(resolved.target.kind === 'object' ||
				resolved.target.kind === 'enum' ||
				resolved.target.kind === 'union')
		)
	}

	// MARK: Types

	/** The Swift type of `schema` without the optional its own `nullable` adds. */
	baseType(schema: Schema, side: Side): string {
		switch (schema.kind) {
			case 'ref':
				return this.typeName(schema.name, side)
			case 'string':
				switch (schema.format) {
					case 'date':
						return this.builtin('CalendarDate')
					case 'date-time':
						return this.builtin('Date')
					case 'decimal':
						return this.builtin('Decimal')
					case 'uuid':
						return this.builtin('UUID')
					case 'byte':
					case 'binary':
						return this.builtin('Data')
					default:
						return this.builtin('String')
				}
			case 'integer':
				return this.builtin(schema.format === 'int32' ? 'Int32' : 'Int64')
			case 'number':
				switch (schema.format) {
					case 'float':
						return this.builtin('Float')
					case 'decimal':
						return this.builtin('Decimal')
					default:
						return this.builtin('Double')
				}
			case 'boolean':
				return this.builtin('Bool')
			case 'enum':
				// The builder names every enum; an inline one keeps its raw values.
				return this.builtin(schema.valueType === 'integer' ? 'Int' : 'String')
			case 'array':
				return `[${this.elementType(schema.items, side)}]`
			case 'map':
				return `[${this.builtin('String')}: ${this.elementType(schema.values, side)}]`
			case 'object':
				// The builder names every object; an inline one is read as loose JSON.
				return `[${this.builtin('String')}: ${this.builtin('JSONValue')}]`
			case 'union':
			case 'unknown':
				return this.builtin('JSONValue')
		}
	}

	/** The type of an array element, map value or union payload: optional when it may be `null`. */
	elementType(schema: Schema, side: Side): string {
		const base = this.baseType(schema, side)

		return this.resolve(schema).nullable && schema.kind !== 'unknown'
			? `${base}?`
			: base
	}

	/** The runtime format a value of `schema` crosses JSON in, if any. */
	wireFormat(schema: Schema): string | undefined {
		const resolved = this.resolve(schema)
		const target = resolved.target

		if (target.kind === 'string' && target.format === 'date-time') {
			return this.builtin('DateTimeFormat')
		}

		if (target.kind === 'string' && target.format === 'uuid') {
			return this.builtin('UUIDFormat')
		}

		if (
			target.kind === 'string' &&
			(target.format === 'byte' || target.format === 'binary')
		) {
			return this.builtin('Base64Format')
		}

		if (target.kind === 'string' && target.format === 'decimal') {
			return this.builtin('DecimalStringFormat')
		}

		if (target.kind === 'number' && target.format === 'decimal') {
			return this.builtin('DecimalFormat')
		}

		return undefined
	}

	/** How a value of `schema` (its own `nullable` left out) crosses JSON. */
	coding(schema: Schema, side: Side): Coding {
		const valueType = this.baseType(schema, side)
		const format = this.wireFormat(schema)

		if (format) {
			return {
				format,
				formatted: true,
				toValue: (expression) => `${expression}.value`,
				toWire: (expression) =>
					`${this.builtin('WireFormatted')}<${format}>(${expression})`,
				valueType,
				wireType: `${this.builtin('WireFormatted')}<${format}>`,
			}
		}

		const resolved = this.resolve(schema)
		const target = resolved.target
		// An alias of an array or a map is read through what it aliases.
		const container =
			target.kind === 'array' || target.kind === 'map' ? target : undefined

		if (container) {
			const inner =
				container.kind === 'array' ? container.items : container.values
			const element = this.elementCoding(inner, side)

			if (element.formatted) {
				const method = container.kind === 'array' ? 'map' : 'mapValues'
				const wireType =
					container.kind === 'array'
						? `[${element.wireType}]`
						: `[${this.builtin('String')}: ${element.wireType}]`

				return {
					format: undefined,
					formatted: true,
					toValue: (expression) =>
						`${expression}.${method} { ${element.toValue('$0')} }`,
					toWire: (expression) =>
						`${expression}.${method} { ${element.toWire('$0')} }`,
					valueType,
					wireType,
				}
			}
		}

		return identityCoding(valueType)
	}

	/** The coding of an element, an optional one when it may be `null`. */
	elementCoding(schema: Schema, side: Side): Coding {
		const coding = this.coding(schema, side)
		const nullable = this.resolve(schema).nullable && schema.kind !== 'unknown'

		if (!nullable) {
			return coding
		}

		if (!coding.formatted) {
			return identityCoding(`${coding.valueType}?`)
		}

		return {
			format: undefined,
			formatted: true,
			toValue: (expression) => `${expression}.map { ${coding.toValue('$0')} }`,
			toWire: (expression) => `${expression}.map { ${coding.toWire('$0')} }`,
			valueType: `${coding.valueType}?`,
			wireType: `${coding.wireType}?`,
		}
	}

	// MARK: Properties

	/** The properties of an object in a shape, as the declaration writes them. */
	planProperties(declaration: Declaration): PropertyPlan[] {
		const { named, side } = declaration
		const schema = named.schema

		if (schema.kind !== 'object') {
			return []
		}

		const fieldShape =
			side === 'request' ||
			(this.requestReached.has(named.name) &&
				!this.requestVariants.has(named.name))
		// The server's shape: a response may leave a writeOnly property out.
		const responseShape = side === 'full'

		return schema.properties
			.filter((property) => !(side === 'request' && property.readOnly))
			.map((property) =>
				this.planProperty(property, side, fieldShape, responseShape),
			)
	}

	private planProperty(
		property: Property,
		side: Side,
		fieldShape: boolean,
		responseShape: boolean,
	): PropertyPlan {
		const resolved = this.resolve(property.schema)
		const coding = this.coding(property.schema, side)
		const nullable = resolved.nullable && property.schema.kind !== 'unknown'
		const required = property.required && !(property.writeOnly && responseShape)
		const isField = !required && nullable && fieldShape
		const defaultLiteral = isField
			? undefined
			: this.defaultLiteral(property.schema, resolved)
		let representation: Representation

		if (isField) {
			representation = 'field'
		} else if ((required || defaultLiteral !== undefined) && !nullable) {
			representation = 'value'
		} else {
			representation = 'optional'
		}

		const declaredType =
			representation === 'field'
				? `${this.builtin('Field')}<${coding.valueType}>`
				: representation === 'optional'
					? `${coding.valueType}?`
					: coding.valueType

		const deprecated = property.schema.deprecated === true

		return {
			coding,
			declaredType,
			defaultLiteral,
			deprecated,
			description: property.schema.description,
			identifier: escapeIdentifier(property.name),
			nullable,
			property,
			representation,
			required,
			resolved,
			storage: deprecated
				? `_${property.name}`
				: escapeIdentifier(property.name),
			wireName: property.wireName,
		}
	}

	/** The document's `default` as a Swift literal of the property's type; `undefined` when it has none Swift can write. */
	defaultLiteral(
		schema: Schema,
		resolved = this.resolve(schema),
	): string | undefined {
		if (!resolved.hasDefault) {
			return undefined
		}

		return this.literal(resolved.default, resolved.target, resolved)
	}

	/** `value` as a literal of `target`'s Swift type. */
	literal(
		value: unknown,
		target: Schema,
		resolved: Resolved,
	): string | undefined {
		switch (target.kind) {
			case 'boolean':
				return typeof value === 'boolean' ? String(value) : undefined
			case 'integer':
				return typeof value === 'number' && Number.isSafeInteger(value)
					? String(value)
					: undefined
			case 'number':
				if (typeof value !== 'number' || !Number.isFinite(value)) {
					return undefined
				}

				if (target.format === 'decimal' && !Number.isInteger(value)) {
					return `${this.builtin('Decimal')}(string: ${stringLiteral(String(value))})!`
				}

				return String(value)
			case 'string':
				if (typeof value !== 'string') {
					return undefined
				}

				switch (target.format) {
					case 'date':
					case 'date-time':
					case 'uuid':
					case 'byte':
					case 'binary':
						return undefined
					case 'decimal':
						return /^-?[0-9]+(\.[0-9]+)?$/.test(value)
							? `${this.builtin('Decimal')}(string: ${stringLiteral(value)})!`
							: undefined
					default:
						return stringLiteral(value)
				}
			case 'enum': {
				if (!resolved.owner) {
					return typeof value === 'string'
						? stringLiteral(value)
						: typeof value === 'number'
							? String(value)
							: undefined
				}

				const found = target.cases.find((entry) => entry.value === value)

				return found ? `.${escapeIdentifier(found.name)}` : undefined
			}
			case 'array':
				return Array.isArray(value) && value.length === 0 ? '[]' : undefined
			case 'map':
				return typeof value === 'object' &&
					value !== null &&
					!Array.isArray(value) &&
					Object.keys(value).length === 0
					? '[:]'
					: undefined
			default:
				return undefined
		}
	}

	// MARK: Enums

	/** The case names of an enum schema, in value order: the model's. */
	enumCases(schema: Pick<EnumSchema, 'cases'>): string[] {
		return schema.cases.map((entry) => entry.name)
	}

	/** A raw value as a Swift literal: `"available"`, `2`. */
	rawValueLiteral(value: string | number): string {
		return typeof value === 'number' ? String(value) : stringLiteral(value)
	}

	// MARK: Unions

	/** The case of each union variant, in order: the model's names. */
	unionCaseNames(schema: UnionSchema): string[] {
		return schema.variants.map((variant) => variant.name)
	}

	/** The model's `declaredTypeNames` with this facade; a schema named like a Swift keyword is refused too. */
	private collectTypeNames(): Set<string> {
		for (const named of this.document.schemas) {
			if (isReservedWord(named.name)) {
				throw new Error(
					`The schema ${named.name} would be a Swift type named like a keyword; rename the component`,
				)
			}
		}

		return new Set(declaredTypeNames(this.document, this.facade).keys())
	}
}

function identityCoding(valueType: string): Coding {
	return {
		format: undefined,
		formatted: false,
		toValue: (expression) => expression,
		toWire: (expression) => expression,
		valueType,
		wireType: valueType,
	}
}
