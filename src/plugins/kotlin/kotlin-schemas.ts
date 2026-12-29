import { escapeIdentifier } from './kotlin-syntax.js'

import { declaredTypeNames } from '@/model/derived-names.js'
import type {
	EnumCase,
	MoldaDocument,
	NamedSchema,
	Operation,
	Property,
	Schema,
	Tag,
	UnionSchema,
} from '@/model/types.js'

/**
 * Which side of the wire a type is read on. `response` is the schema as the
 * server sends it; `request` is the shape a client sends, which leaves out
 * readOnly properties (see `SchemaIndex`).
 */
export type Shape = 'response' | 'request'

/** A schema behind its references: the declared type it names, or the value schema an alias stands for. */
export type ResolvedSchema = {
	/** The last schema the references lead to. */
	schema: Schema
	/** Set when that schema is a declared type (object, enum, union). */
	declared?: NamedSchema
	/** `null` is valid: on the reference or on any schema it leads through. */
	nullable: boolean
	/** The nearest `default`: the reference's own before its target's. */
	default: unknown
	description?: string
	deprecated: boolean
}

/** Objects, enums and unions are classes; every other named schema is a `typealias`. */
export function isDeclaredKind(schema: Schema): boolean {
	return (
		schema.kind === 'object' ||
		schema.kind === 'enum' ||
		schema.kind === 'union'
	)
}

function upperFirst(name: string): string {
	return name.charAt(0).toUpperCase() + name.slice(1)
}

/**
 * The enum case for each value, in order: the model's case name with its
 * first letter in capitals (`consoleProfileRead` → `ConsoleProfileRead`,
 * `value1` → `Value1`, `unknownValue` → `UnknownValue`).
 */
export function enumCaseNames(cases: EnumCase[]): string[] {
	return cases.map((entry) => upperFirst(entry.name))
}

/**
 * The case for each variant of a union, in order: the model's name with its
 * first letter in capitals (`cat` → `Pet.Cat`, `variant1` → `Variant1`).
 */
export function unionCaseNames(union: UnionSchema): string[] {
	return union.variants.map((variant) => upperFirst(variant.name))
}

/** The model's `PetApi`. */
export function tagApiName(tag: Tag): string {
	return tag.typeName
}

/** The model's `CreateOrderErrorCode`. */
export function errorCodeName(operation: Operation): string {
	const name = operation.errorCodeType?.name

	if (name === undefined) {
		throw new Error(`${operation.id} declares no error codes`)
	}

	return name
}

/** The option, else the model's `facadeName`: the title in PascalCase plus `Api` (`Acme · console` → `AcmeConsoleApi`). */
export function facadeName(document: MoldaDocument, option?: string): string {
	return option ?? document.facadeName
}

/**
 * The document indexed for the Kotlin plugins: schemas by name, the request
 * shapes, and every top-level name the package declares.
 *
 * **Request shapes.** A schema is in the request set when some request body
 * reaches it, through properties that are not readOnly, items, map values,
 * variants and aliases. The model names the ones that get a second
 * declaration (`NamedSchema.requestName`): `<Name>` is then the server's
 * shape (readOnly properties as declared, writeOnly ones optional, since a
 * response leaves them out) and `<Name>Request` the client's (no readOnly
 * property, writeOnly ones as declared). Every other schema is one class for
 * both directions, its writeOnly properties optional.
 */
export class SchemaIndex {
	readonly byName: ReadonlyMap<string, NamedSchema>
	/** Schemas some request body reaches: the model's `NamedSchema.reachedByRequest`. */
	readonly requestSchemas: ReadonlySet<string>
	/** Schemas with a `<Name>Request` class. */
	readonly requestVariants: ReadonlySet<string>

	constructor(readonly document: MoldaDocument) {
		this.byName = new Map(
			document.schemas.map((named) => [
				named.name,
				named,
			]),
		)
		this.requestSchemas = new Set(
			document.schemas
				.filter((named) => named.reachedByRequest === true)
				.map((named) => named.name),
		)
		this.requestVariants = new Set(
			document.schemas
				.filter((named) => named.requestName !== undefined)
				.map((named) => named.name),
		)
	}

	named(name: string): NamedSchema {
		const found = this.byName.get(name)

		if (!found) {
			throw new Error(
				`The model references the schema ${name}, which it does not list`,
			)
		}

		return found
	}

	/** The class name for a declared schema read in `shape`. */
	className(name: string, shape: Shape): string {
		const requestName = this.byName.get(name)?.requestName

		return shape === 'request' && requestName !== undefined ? requestName : name
	}

	/**
	 * True when the class `name` is sent by the client, so an optional
	 * nullable property needs `Field` to tell absent from `null`.
	 */
	isSent(name: string, shape: Shape): boolean {
		if (shape === 'request') {
			return true
		}

		return this.requestSchemas.has(name) && !this.requestVariants.has(name)
	}

	/** The properties of an object class in `shape`: a request shape leaves readOnly ones out. */
	propertiesOf(properties: Property[], shape: Shape, name: string): Property[] {
		const isRequestVariant =
			shape === 'request' && this.requestVariants.has(name)

		return isRequestVariant
			? properties.filter((property) => !property.readOnly)
			: properties
	}

	/** Follows references through aliases until a declared type or a value schema. */
	resolve(schema: Schema): ResolvedSchema {
		let current = schema
		let nullable = schema.nullable === true
		let defaultValue = schema.default
		let description = schema.description
		let deprecated = schema.deprecated === true
		const visited = new Set<string>()

		while (current.kind === 'ref') {
			if (visited.has(current.name)) {
				throw new Error(
					`The schema ${current.name} is an alias of itself; Kotlin cannot declare it`,
				)
			}

			visited.add(current.name)

			const target = this.named(current.name)

			nullable ||= target.schema.nullable === true
			defaultValue ??= target.schema.default
			description ??= target.description ?? target.schema.description
			deprecated ||=
				target.deprecated === true || target.schema.deprecated === true

			if (isDeclaredKind(target.schema)) {
				return {
					declared: target,
					default: defaultValue,
					deprecated,
					nullable,
					schema: target.schema,
					...(description !== undefined
						? {
								description,
							}
						: {}),
				}
			}

			current = target.schema
		}

		return {
			default: defaultValue,
			deprecated,
			nullable,
			schema: current,
			...(description !== undefined
				? {
						description,
					}
				: {}),
		}
	}

	/** Every top-level name the plugins declare: the model's `declaredTypeNames` with this facade, none a Kotlin keyword. */
	packageNames(facade: string): Set<string> {
		const names = new Set(declaredTypeNames(this.document, facade).keys())

		for (const name of names) {
			if (escapeIdentifier(name) !== name) {
				throw new Error(`The Kotlin type ${name} is a keyword; rename it`)
			}
		}

		return names
	}
}
