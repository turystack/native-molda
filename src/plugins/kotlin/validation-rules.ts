import type { Shape } from './kotlin-schemas.js'
import { doubleLiteral, indentLines, stringLiteral } from './kotlin-syntax.js'
import type { KotlinTypes } from './kotlin-types.js'

import type { NumericBounds, Schema } from '@/model/types.js'

/** The OpenAPI formats a `String` is checked against: the runtime's `StringFormat` cases. */
const STRING_FORMATS: Record<string, string> = {
	email: 'Email',
	uri: 'Uri',
}

const BOUND_NAMES = [
	'minimum',
	'maximum',
	'exclusiveMinimum',
	'exclusiveMaximum',
	'multipleOf',
] as const

function boundsOf(schema: NumericBounds): [
	string,
	number,
][] {
	return BOUND_NAMES.filter((name) => schema[name] !== undefined).map(
		(name) => [
			name,
			schema[name]!,
		],
	)
}

/**
 * Writes the runtime rule calls for a value: one `context.<rule>(value, at,
 * …constraints)` per constrained value, `context.nested` for an object or a
 * union (which validate themselves), `context.openEnum` for an enum (an
 * `Unknown` value is `invalid_value`). A rule is written only when the
 * schema has a constraint. Formats the runtime cannot check (`ipv4`,
 * `ipv6`, `duration`, `byte`, `binary`) are skipped; `date` and `date-time`
 * are `LocalDate` and `Instant`, valid by their type; a `uuid` is a `UUID`
 * read leniently, so its strict RFC 9562 check runs on its text.
 */
export class ValidationRules {
	constructor(readonly types: KotlinTypes) {}

	/**
	 * The lines validating `value` (a Kotlin expression, `nullable` when its
	 * type is), at `at` (a Kotlin expression: a wire name literal, an item's
	 * segment, or `null` for the value at the current path).
	 */
	rules(
		schema: Schema,
		value: string,
		at: string,
		nullable: boolean,
		shape: Shape,
		depth = 0,
	): string[] {
		const type = this.types.typeOf(schema, shape)
		const resolved = type.resolved

		if (resolved.declared) {
			if (resolved.schema.kind === 'enum') {
				return [
					`context.openEnum(${value}, ${at}, ${type.text}.Serializer.known)`,
				]
			}

			return [
				`context.nested(${value}, ${at})`,
			]
		}

		const target = resolved.schema
		const safeCall = nullable ? '?.' : '.'

		switch (target.kind) {
			case 'string': {
				if (
					target.format === 'binary' ||
					target.format === 'byte' ||
					target.format === 'date' ||
					target.format === 'date-time' ||
					target.format === 'decimal'
				) {
					// The value is bytes, a date or a BigDecimal, not text: no string rule applies.
					return []
				}

				if (target.format === 'uuid') {
					return [
						`context.string(${value}${safeCall}toString(), ${at}, format = ${this.types.runtime('StringFormat')}.Uuid)`,
					]
				}

				const constraints: string[] = []

				if (target.minLength !== undefined) {
					constraints.push(`minLength = ${target.minLength}`)
				}

				if (target.maxLength !== undefined) {
					constraints.push(`maxLength = ${target.maxLength}`)
				}

				if (target.pattern !== undefined) {
					constraints.push(`pattern = ${stringLiteral(target.pattern)}`)
				}

				const format = target.format ? STRING_FORMATS[target.format] : undefined

				if (format) {
					constraints.push(
						`format = ${this.types.runtime('StringFormat')}.${format}`,
					)
				}

				return constraints.length > 0
					? [
							`context.string(${value}, ${at}, ${constraints.join(', ')})`,
						]
					: []
			}
			case 'integer': {
				const bounds = boundsOf(target)

				if (bounds.length === 0) {
					return []
				}

				const integral = bounds.every(([, bound]) =>
					Number.isSafeInteger(bound),
				)

				if (integral) {
					return [
						`context.integer(${value}, ${at}, ${bounds.map(([name, bound]) => `${name} = ${bound}`).join(', ')})`,
					]
				}

				// A fractional bound on an integer: compared as a number.
				return [
					`context.number(${value}${safeCall}toDouble(), ${at}, ${bounds.map(([name, bound]) => `${name} = ${doubleLiteral(bound)}`).join(', ')})`,
				]
			}
			case 'number': {
				const bounds = boundsOf(target)

				if (bounds.length === 0) {
					return []
				}

				const literal =
					target.format === 'decimal'
						? (bound: number) =>
								`${this.types.use('java.math.BigDecimal')}(${stringLiteral(String(bound))})`
						: doubleLiteral

				return [
					`context.number(${value}, ${at}, ${bounds.map(([name, bound]) => `${name} = ${literal(bound)}`).join(', ')})`,
				]
			}
			case 'array': {
				const constraints: string[] = []

				if (target.minItems !== undefined) {
					constraints.push(`minItems = ${target.minItems}`)
				}

				if (target.maxItems !== undefined) {
					constraints.push(`maxItems = ${target.maxItems}`)
				}

				if (target.uniqueItems === true) {
					constraints.push('uniqueItems = true')
				}

				const { item, segment } = lambdaNames(depth)
				const itemType = this.types.typeOf(target.items, shape)
				const itemRules = this.rules(
					target.items,
					item,
					segment,
					itemType.nullable,
					shape,
					depth + 1,
				)
				const call = `context.array(${[
					value,
					at,
					...constraints,
				].join(', ')})`

				if (itemRules.length === 0) {
					return constraints.length > 0
						? [
								call,
							]
						: []
				}

				return [
					`${call} { ${item}, ${segment} ->\n${indentLines(itemRules.join('\n'), '    ')}\n}`,
				]
			}
			case 'map': {
				const { item, segment } = lambdaNames(depth)
				const valueType = this.types.typeOf(target.values, shape)
				const valueRules = this.rules(
					target.values,
					item,
					segment,
					valueType.nullable,
					shape,
					depth + 1,
				)

				return valueRules.length > 0
					? [
							`context.map(${value}, ${at}) { ${item}, ${segment} ->\n${indentLines(valueRules.join('\n'), '    ')}\n}`,
						]
					: []
			}
			default:
				return []
		}
	}
}

/** `item`/`segment` for the first list, `item2`/`segment2` for a list inside it. */
function lambdaNames(depth: number): {
	item: string
	segment: string
} {
	const suffix = depth === 0 ? '' : String(depth + 1)

	return {
		item: `item${suffix}`,
		segment: `segment${suffix}`,
	}
}
