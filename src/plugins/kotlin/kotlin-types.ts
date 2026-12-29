import type { KotlinFile } from './kotlin-file.js'
import {
	enumCaseNames,
	type ResolvedSchema,
	type SchemaIndex,
	type Shape,
} from './kotlin-schemas.js'
import {
	doubleLiteral,
	floatLiteral,
	longLiteral,
	stringLiteral,
} from './kotlin-syntax.js'

import type { Schema } from '@/model/types.js'

export const RUNTIME = 'com.turystack.molda.runtime'

/** A schema as a Kotlin type. */
export type KotlinType = {
	/** The type without `?`; serializers of nested types are written on them as type annotations. */
	text: string
	/** The runtime serializer the type needs (`InstantSerializer`), written on the property or the type argument. */
	serializer?: string
	nullable: boolean
	resolved: ResolvedSchema
}

/**
 * Writes schemas as Kotlin types, serializers and literals inside one file.
 * `scope` holds the nested names of the declaration being written, so a type
 * they shadow is written fully qualified.
 */
export class KotlinTypes {
	constructor(
		readonly file: KotlinFile,
		readonly index: SchemaIndex,
		readonly scope: ReadonlySet<string> = new Set(),
	) {}

	/** The same writer inside a declaration that nests `names`. */
	within(names: Iterable<string>): KotlinTypes {
		return new KotlinTypes(
			this.file,
			this.index,
			new Set([
				...this.scope,
				...names,
			]),
		)
	}

	use(qualifiedName: string): string {
		return this.file.use(qualifiedName, this.scope)
	}

	runtime(name: string): string {
		return this.use(`${RUNTIME}.${name}`)
	}

	/** A class this package declares. */
	local(name: string): string {
		return this.file.local(name, this.scope)
	}

	typeOf(schema: Schema, shape: Shape): KotlinType {
		const resolved = this.index.resolve(schema)
		const base = {
			nullable: resolved.nullable,
			resolved,
		}

		if (resolved.declared) {
			return {
				...base,
				text: this.local(this.index.className(resolved.declared.name, shape)),
			}
		}

		const value = resolved.schema

		switch (value.kind) {
			case 'string':
				switch (value.format) {
					case 'date':
						return {
							...base,
							text: this.use('kotlinx.datetime.LocalDate'),
						}
					case 'date-time':
						return {
							...base,
							serializer: this.runtime('InstantSerializer'),
							text: this.use('kotlinx.datetime.Instant'),
						}
					case 'uuid':
						return {
							...base,
							serializer: this.runtime('UuidSerializer'),
							text: this.use('java.util.UUID'),
						}
					case 'decimal':
						// Money kept as text on the wire: every digit, no trip through Double.
						return {
							...base,
							serializer: this.runtime('BigDecimalStringSerializer'),
							text: this.use('java.math.BigDecimal'),
						}
					case 'byte':
					case 'binary':
						// Bytes, as Swift's `Data`: base64 text in JSON (`Base64ByteArraySerializer`),
						// the raw bytes as a whole body or a file part.
						return {
							...base,
							serializer: this.runtime('Base64ByteArraySerializer'),
							text: this.use('kotlin.ByteArray'),
						}
					default:
						return {
							...base,
							text: this.use('kotlin.String'),
						}
				}
			case 'integer':
				return {
					...base,
					text: this.use(
						value.format === 'int32' ? 'kotlin.Int' : 'kotlin.Long',
					),
				}
			case 'number':
				if (value.format === 'decimal') {
					return {
						...base,
						serializer: this.runtime('BigDecimalSerializer'),
						text: this.use('java.math.BigDecimal'),
					}
				}

				return {
					...base,
					text: this.use(
						value.format === 'float' ? 'kotlin.Float' : 'kotlin.Double',
					),
				}
			case 'boolean':
				return {
					...base,
					text: this.use('kotlin.Boolean'),
				}
			case 'enum':
				// The model names every enum; an unnamed one keeps its raw values.
				return {
					...base,
					text: this.use(
						value.valueType === 'integer' ? 'kotlin.Long' : 'kotlin.String',
					),
				}
			case 'array':
				return {
					...base,
					text: `${this.use('kotlin.collections.List')}<${this.argument(this.typeOf(value.items, shape))}>`,
				}
			case 'map':
				return {
					...base,
					text: `${this.use('kotlin.collections.Map')}<${this.use('kotlin.String')}, ${this.argument(this.typeOf(value.values, shape))}>`,
				}
			case 'object':
				return {
					...base,
					text: this.use('kotlinx.serialization.json.JsonObject'),
				}
			default:
				return {
					...base,
					text: this.use('kotlinx.serialization.json.JsonElement'),
				}
		}
	}

	/** A type in a type-argument position: its serializer as a type annotation, `?` when nullable. */
	argument(type: KotlinType): string {
		const annotation = type.serializer
			? `@${this.use('kotlinx.serialization.Serializable')}(with = ${type.serializer}::class) `
			: ''

		return `${annotation}${type.text}${type.nullable ? '?' : ''}`
	}

	/** The `KSerializer` expression of a schema, `.nullable` when `null` is valid. */
	serializerOf(schema: Schema, shape: Shape): string {
		const type = this.typeOf(schema, shape)
		const plain = this.plainSerializerOf(type, shape)

		return type.nullable
			? `${plain}.${this.file.useFunction('kotlinx.serialization.builtins.nullable')}`
			: plain
	}

	/** The serializer of the type without `null`. */
	plainSerializerOf(type: KotlinType, shape: Shape): string {
		if (type.serializer) {
			return type.serializer
		}

		const value = type.resolved.schema
		const builtin = (name: string): string =>
			`${this.use(name)}.${this.file.useFunction('kotlinx.serialization.builtins.serializer')}()`

		if (type.resolved.declared) {
			return `${type.text}.serializer()`
		}

		switch (value.kind) {
			case 'string':
				if (value.format === 'date') {
					return `${type.text}.serializer()`
				}

				return builtin('kotlin.String')
			case 'integer':
				return builtin(value.format === 'int32' ? 'kotlin.Int' : 'kotlin.Long')
			case 'number':
				return builtin(
					value.format === 'float' ? 'kotlin.Float' : 'kotlin.Double',
				)
			case 'boolean':
				return builtin('kotlin.Boolean')
			case 'enum':
				return builtin(
					value.valueType === 'integer' ? 'kotlin.Long' : 'kotlin.String',
				)
			case 'array':
				return `${this.use('kotlinx.serialization.builtins.ListSerializer')}(${this.serializerOf(value.items, shape)})`
			case 'map':
				return `${this.use('kotlinx.serialization.builtins.MapSerializer')}(${builtin('kotlin.String')}, ${this.serializerOf(value.values, shape)})`
			case 'object':
				return `${this.use('kotlinx.serialization.json.JsonObject')}.serializer()`
			default:
				return `${this.use('kotlinx.serialization.json.JsonElement')}.serializer()`
		}
	}

	/**
	 * The document's `default` as a Kotlin expression of `type`, or undefined
	 * when it has no literal form here (an object, a union, a value of the
	 * wrong type): the property then has no default.
	 */
	defaultOf(
		type: KotlinType,
		value: unknown,
		shape: Shape,
	): string | undefined {
		if (value === null) {
			return type.nullable ? 'null' : undefined
		}

		const schema = type.resolved.schema

		if (type.resolved.declared) {
			if (schema.kind !== 'enum') {
				return undefined
			}

			const index = schema.values.indexOf(value as string | number)

			if (index === -1) {
				return undefined
			}

			const cases = enumCaseNames(schema.cases)

			return `${type.text}.${cases[index]}`
		}

		switch (schema.kind) {
			case 'string':
				if (typeof value !== 'string') {
					return undefined
				}

				switch (schema.format) {
					case 'date':
						return `${type.text}.parse(${stringLiteral(value)})`
					case 'date-time':
						return `${type.text}.parse(${stringLiteral(value)})`
					case 'uuid':
						return `${type.text}.fromString(${stringLiteral(value)})`
					case 'decimal':
						return /^-?[0-9]+(\.[0-9]+)?$/.test(value)
							? `${type.text}(${stringLiteral(value)})`
							: undefined
					case 'byte':
					case 'binary':
						return undefined
					default:
						return stringLiteral(value)
				}
			case 'integer':
				if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
					return undefined
				}

				return schema.format === 'int32' ? String(value) : longLiteral(value)
			case 'number':
				if (typeof value !== 'number' || !Number.isFinite(value)) {
					return undefined
				}

				if (schema.format === 'decimal') {
					return `${type.text}(${stringLiteral(String(value))})`
				}

				return schema.format === 'float'
					? floatLiteral(value)
					: doubleLiteral(value)
			case 'boolean':
				return typeof value === 'boolean' ? String(value) : undefined
			case 'enum':
				if (schema.valueType === 'integer') {
					return typeof value === 'number' && Number.isSafeInteger(value)
						? longLiteral(value)
						: undefined
				}

				return typeof value === 'string' ? stringLiteral(value) : undefined
			case 'array': {
				if (!Array.isArray(value)) {
					return undefined
				}

				if (value.length === 0) {
					return 'emptyList()'
				}

				const itemType = this.typeOf(schema.items, shape)
				const items = value.map((item) => this.defaultOf(itemType, item, shape))

				return items.every((item) => item !== undefined)
					? `listOf(${items.join(', ')})`
					: undefined
			}
			case 'map': {
				const isEmptyObject =
					typeof value === 'object' &&
					!Array.isArray(value) &&
					Object.keys(value).length === 0

				return isEmptyObject ? 'emptyMap()' : undefined
			}
			default:
				return undefined
		}
	}
}
