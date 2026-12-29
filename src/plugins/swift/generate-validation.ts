import type { Declaration, SwiftContext } from './context.js'
import { escapeIdentifier, rawStringLiteral, stringLiteral } from './naming.js'

import type { Schema, UnionSchema } from '@/model/types.js'
import type { GeneratedFile } from '@/plugin/types.js'

const INDENT = '    '

/**
 * One `Validatable` conformance per struct, open enum and union:
 * `<directory>/Validation/<TypeName>+Validatable.swift`. An alias (an array,
 * a string with a pattern) has no type of its own to conform: its rules are
 * written where it is used.
 */
export function generateValidation(
	context: SwiftContext,
	directory: string,
): GeneratedFile[] {
	const files: GeneratedFile[] = []

	for (const declaration of context.declarations()) {
		const kind = declaration.named.schema.kind

		if (kind !== 'object' && kind !== 'enum' && kind !== 'union') {
			continue
		}

		files.push({
			content: conformanceSource(context, declaration),
			path: `${directory}/Validation/${declaration.typeName}+Validatable.swift`,
		})
	}

	return files
}

function conformanceSource(
	context: SwiftContext,
	declaration: Declaration,
): string {
	const schema = declaration.named.schema
	let rules: string[]

	switch (schema.kind) {
		case 'object':
			rules = context.planProperties(declaration).flatMap((plan) =>
				validationRules(context, {
					expression:
						plan.representation === 'field'
							? `self.${plan.storage}.value`
							: `self.${plan.storage}`,
					key: plan.wireName,
					optional: plan.representation !== 'value',
					schema: plan.property.schema,
					side: declaration.side,
				}),
			)
			break
		case 'enum':
			rules = [
				'context.known(self)',
			]
			break
		case 'union':
			rules = unionRules(context, schema, declaration.side)
			break
		default:
			rules = []
	}

	const signature = `public func validate(into context: inout ${context.builtin('ValidationContext')})`
	const body =
		rules.length === 0
			? [
					`${INDENT}${signature} {}`,
				]
			: [
					`${INDENT}${signature} {`,
					...rules.map((line) => `${INDENT}${INDENT}${line}`),
					`${INDENT}}`,
				]

	return [
		'import Foundation',
		'import MoldaRuntime',
		'',
		// A deprecated type's own conformance is no use of it: inside a deprecated extension Swift does not warn.
		...(declaration.named.deprecated || declaration.named.schema.deprecated
			? [
					'@available(*, deprecated)',
				]
			: []),
		`extension ${declaration.typeName}: ${context.builtin('Validatable')} {`,
		...body,
		'}',
		'',
	].join('\n')
}

function unionRules(
	context: SwiftContext,
	schema: UnionSchema,
	side: Declaration['side'],
): string[] {
	const cases = context.unionCaseNames(schema)
	const lines = [
		'switch self {',
	]

	schema.variants.forEach(({ schema: variant }, index) => {
		const rules = validationRules(context, {
			expression: 'value',
			key: undefined,
			optional: context.resolve(variant).nullable,
			schema: variant,
			side,
		})
		const name = escapeIdentifier(cases[index]!)

		if (rules.length === 0) {
			lines.push(`case .${name}: break`)
		} else {
			lines.push(
				`case .${name}(let value):`,
				...rules.map((line) => `${INDENT}${line}`),
			)
		}
	})

	// A value no variant matches has no rules to break: it is kept, not judged.
	lines.push('case .unknown: break', '}')

	return lines
}

export type RuleTarget = {
	/** The Swift expression of the value: `self.name`, `element`, `body`. */
	expression: string
	/** Whether the expression is optional (`nil` skips every rule). */
	optional: boolean
	/** The wire name the issue path gets, or none to stay at the current path. */
	key: string | undefined
	schema: Schema
	side: Declaration['side']
	/** How deep inside `each` closures the rule sits, to name their elements apart. */
	depth?: number
}

/**
 * The `ValidationContext` calls for one value: the rule helpers with the
 * schema's constraints (string length, pattern and format; numeric bounds and
 * `multipleOf`; item counts and unique items), `nested` into a struct or a
 * union, `known` for an open enum, and `each` into the elements of an array
 * or map whose elements have rules. Formats the runtime has no check for
 * (`ipv4`, `ipv6`, `duration`, `byte`, `binary`) and formats the Swift type
 * already guarantees (`date` as `CalendarDate`, `date-time` as `Date`) emit
 * nothing.
 */
export function validationRules(
	context: SwiftContext,
	target: RuleTarget,
): string[] {
	const { expression, optional, key, schema, side } = target
	const depth = target.depth ?? 0
	const resolved = context.resolve(schema)
	const value = resolved.target
	const at = key === undefined ? '' : `, at: ${stringLiteral(key)}`

	if (context.isNominal(schema)) {
		return value.kind === 'enum'
			? [
					`context.known(${expression}${at})`,
				]
			: [
					`context.nested(${expression}${at})`,
				]
	}

	switch (value.kind) {
		case 'string': {
			const parameters: string[] = []
			let subject = expression

			if (
				value.format === 'date' ||
				value.format === 'date-time' ||
				value.format === 'decimal' ||
				value.format === 'byte' ||
				value.format === 'binary'
			) {
				// The value is a `Date`, a `Decimal` or `Data`, not text: no string rule applies.
				return []
			}

			if (value.minLength !== undefined) {
				parameters.push(`minLength: ${value.minLength}`)
			}

			if (value.maxLength !== undefined) {
				parameters.push(`maxLength: ${value.maxLength}`)
			}

			if (value.pattern !== undefined) {
				parameters.push(`pattern: ${rawStringLiteral(value.pattern)}`)
			}

			if (value.format === 'email') {
				parameters.push('format: .email')
			} else if (value.format === 'uri') {
				parameters.push('format: .uri')
			} else if (value.format === 'uuid') {
				// Decoding takes any 8-4-4-4-12 hex; the rule is Zod's strict RFC 9562 one.
				subject = `${expression}${optional ? '?' : ''}.uuidString.lowercased()`
				parameters.push('format: .uuid')
			}

			return parameters.length === 0
				? []
				: [
						`context.string(${[
							subject + at,
							...parameters,
						].join(', ')})`,
					]
		}
		case 'integer': {
			const parameters = boundParameters(value, (bound) =>
				Number.isSafeInteger(bound) ? String(bound) : undefined,
			)

			return parameters.length === 0
				? []
				: [
						`context.integer(${[
							expression + at,
							...parameters,
						].join(', ')})`,
					]
		}
		case 'number': {
			const decimal = value.format === 'decimal'
			const parameters = boundParameters(value, (bound) =>
				decimal && !Number.isInteger(bound)
					? `${context.builtin('Decimal')}(string: ${stringLiteral(String(bound))})!`
					: String(bound),
			)

			return parameters.length === 0
				? []
				: [
						`context.number(${[
							expression + at,
							...parameters,
						].join(', ')})`,
					]
		}
		case 'array':
		case 'map': {
			const lines: string[] = []

			if (value.kind === 'array') {
				const parameters: string[] = []

				if (value.minItems !== undefined) {
					parameters.push(`minItems: ${value.minItems}`)
				}

				if (value.maxItems !== undefined) {
					parameters.push(`maxItems: ${value.maxItems}`)
				}

				if (value.uniqueItems) {
					parameters.push('uniqueItems: true')
				}

				if (parameters.length > 0) {
					lines.push(
						`context.array(${[
							expression + at,
							...parameters,
						].join(', ')})`,
					)
				}
			}

			const element = value.kind === 'array' ? value.items : value.values
			const elementNullable = context.resolve(element).nullable
			const kind = context.resolve(element).target.kind

			if (context.isNominal(element) && !elementNullable && kind !== 'enum') {
				lines.push(`context.nested(${expression}${at})`)

				return lines
			}

			const name = depth === 0 ? 'element' : `element${depth}`
			const inner = validationRules(context, {
				depth: depth + 1,
				expression: name,
				key: undefined,
				optional: elementNullable,
				schema: element,
				side,
			})

			if (inner.length > 0) {
				lines.push(
					`context.each(${expression}${at}) { context, ${name} in`,
					...inner.map((line) => `${INDENT}${line}`),
					'}',
				)
			}

			return lines
		}
		default:
			return []
	}
}

/** `minimum: 1, exclusiveMaximum: 10, multipleOf: 2`, in the helpers' parameter order. */
function boundParameters(
	bounds: {
		minimum?: number
		maximum?: number
		exclusiveMinimum?: number
		exclusiveMaximum?: number
		multipleOf?: number
	},
	literal: (bound: number) => string | undefined,
): string[] {
	const parameters: string[] = []

	for (const name of [
		'minimum',
		'maximum',
		'exclusiveMinimum',
		'exclusiveMaximum',
		'multipleOf',
	] as const) {
		const bound = bounds[name]

		if (bound === undefined || !Number.isFinite(bound)) {
			continue
		}

		const text = literal(bound)

		if (text !== undefined) {
			parameters.push(`${name}: ${text}`)
		}
	}

	return parameters
}
