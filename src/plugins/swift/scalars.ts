import type { SwiftContext } from './context.js'

import type { Schema } from '@/model/types.js'

/**
 * Whether a value of `schema` is written as one piece of text in a query, a
 * header, a path or a form: a string, a number, a boolean, an open enum, or a
 * union of those.
 */
export function isScalar(context: SwiftContext, schema: Schema): boolean {
	const resolved = context.resolve(schema)
	const target = resolved.target

	switch (target.kind) {
		case 'string':
		case 'integer':
		case 'number':
		case 'boolean':
		case 'enum':
			return true
		case 'union':
			return (
				resolved.owner !== undefined &&
				target.variants.every((variant) => isScalar(context, variant.schema))
			)
		default:
			return false
	}
}

/**
 * The text of a scalar value as the contract writes it in a query, a header
 * or a path (`HTTPRequest.queryValue`): booleans `true`/`false`, numbers in
 * plain digits, dates in their wire form, a UUID in lowercase, an enum by its
 * raw value. A `String` is itself.
 */
export function scalarText(
	context: SwiftContext,
	expression: string,
	schema: Schema,
): string {
	const resolved = context.resolve(schema)
	const target = resolved.target
	const request = context.builtin('HTTPRequest')

	switch (target.kind) {
		case 'string':
			switch (target.format) {
				case 'byte':
				case 'binary':
				case 'date':
				case 'date-time':
				case 'decimal':
				case 'uuid':
					return `${request}.queryValue(${expression})`
				default:
					return expression
			}
		case 'enum':
			return resolved.owner || target.valueType === 'integer'
				? `${request}.queryValue(${expression})`
				: expression
		case 'union':
			return `${expression}.description`
		default:
			return `${request}.queryValue(${expression})`
	}
}

/** Whether `scalarText` hands the expression back as it is (a plain `String`). */
export function isPlainText(context: SwiftContext, schema: Schema): boolean {
	return scalarText(context, '$0', schema) === '$0'
}

/**
 * `expression` (of an optional or `Field` type) turned into text: `name` for
 * a `String`, else `name.map { HTTPRequest.queryValue($0) }`.
 */
export function mappedText(
	context: SwiftContext,
	expression: string,
	schema: Schema,
): string {
	return isPlainText(context, schema)
		? expression
		: `${expression}.map { ${scalarText(context, '$0', schema)} }`
}
