import type { Declaration, PropertyPlan, SwiftContext } from './context.js'
import { docComment, escapeIdentifier, stringLiteral } from './naming.js'
import { isScalar, scalarText } from './scalars.js'

import { enumLabelKey } from '@/model/labels.js'
import type {
	EnumSchema,
	NamedSchema,
	Schema,
	UnionSchema,
} from '@/model/types.js'
import type { GeneratedFile } from '@/plugin/types.js'

const INDENT = '    '

/** One file per declaration: `<directory>/Types/<TypeName>.swift`. */
export function generateTypes(
	context: SwiftContext,
	directory: string,
): GeneratedFile[] {
	return context.declarations().map((declaration) => ({
		content: declarationSource(context, declaration),
		path: `${directory}/Types/${declaration.typeName}.swift`,
	}))
}

function declarationSource(
	context: SwiftContext,
	declaration: Declaration,
): string {
	const { named } = declaration
	const schema = named.schema
	let body: string[]

	switch (schema.kind) {
		case 'object':
			body = structSource(context, declaration)
			break
		case 'enum':
			body = openEnumSource(
				context,
				declaration.typeName,
				schema,
				named,
				named.labelNamespace ?? 'default',
			)
			break
		case 'union':
			body = unionSource(context, declaration, schema)
			break
		default:
			body = aliasSource(context, declaration)
	}

	return [
		'import Foundation',
		'import MoldaRuntime',
		'',
		...body,
		'',
	].join('\n')
}

/** The doc comment and `@available` of a named schema. */
function preamble(named: NamedSchema, extra?: string): string[] {
	const description = named.description ?? named.schema.description
	const lines = docComment(
		[
			description,
			extra,
		]
			.filter(Boolean)
			.join('\n\n'),
	)

	if (named.deprecated || named.schema.deprecated) {
		lines.push('@available(*, deprecated)')
	}

	return lines
}

/** The conformances every generated value has. */
function valueConformances(context: SwiftContext): string {
	return [
		'Codable',
		'Hashable',
		'Sendable',
	]
		.map((name) => context.builtin(name))
		.join(', ')
}

// MARK: Structs

function structSource(
	context: SwiftContext,
	declaration: Declaration,
): string[] {
	const plans = context.planProperties(declaration)
	const { typeName, named } = declaration
	const extra =
		declaration.side === 'request'
			? `The request shape of \`${named.name}\`: its readOnly properties left out.`
			: undefined
	const lines = [
		...preamble(named, extra),
		`public struct ${typeName}: ${valueConformances(context)} {`,
	]

	for (const plan of plans) {
		lines.push(...docComment(plan.description, INDENT))

		if (plan.deprecated) {
			lines.push(
				`${INDENT}@available(*, deprecated)`,
				`${INDENT}public var ${plan.identifier}: ${plan.declaredType} {`,
				`${INDENT}${INDENT}get { ${plan.storage} }`,
				`${INDENT}${INDENT}set { ${plan.storage} = newValue }`,
				`${INDENT}}`,
				`${INDENT}var ${plan.storage}: ${plan.declaredType}`,
			)
		} else {
			lines.push(`${INDENT}public var ${plan.identifier}: ${plan.declaredType}`)
		}
	}

	if (plans.length > 0) {
		lines.push('')
	}

	lines.push(...memberwiseInit(plans))
	lines.push('')

	if (plans.length === 0) {
		lines.push(
			`${INDENT}public init(from decoder: any ${context.builtin('Decoder')}) throws {`,
			`${INDENT}${INDENT}// Only an object is this type: in a union, a string or a number must not read as it.`,
			`${INDENT}${INDENT}guard case .object = try ${context.builtin('JSONValue')}(from: decoder) else {`,
			`${INDENT}${INDENT}${INDENT}throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "Expected an object."))`,
			`${INDENT}${INDENT}}`,
			`${INDENT}}`,
			'',
			`${INDENT}public func encode(to encoder: any ${context.builtin('Encoder')}) throws {`,
			`${INDENT}${INDENT}var container = encoder.singleValueContainer()`,
			`${INDENT}${INDENT}try container.encode([${context.builtin('String')}: ${context.builtin('JSONValue')}]())`,
			`${INDENT}}`,
			'}',
		)

		return lines
	}

	lines.push(
		`${INDENT}private enum CodingKeys: ${context.builtin('String')}, ${context.builtin('CodingKey')} {`,
	)

	for (const plan of plans) {
		const bare = plan.identifier.replaceAll('`', '')
		const raw =
			bare === plan.wireName ? '' : ` = ${stringLiteral(plan.wireName)}`

		lines.push(`${INDENT}${INDENT}case ${plan.identifier}${raw}`)
	}

	lines.push(`${INDENT}}`, '')
	lines.push(
		`${INDENT}public init(from decoder: any ${context.builtin('Decoder')}) throws {`,
		`${INDENT}${INDENT}let container = try decoder.container(keyedBy: CodingKeys.self)`,
	)

	for (const plan of plans) {
		lines.push(
			`${INDENT}${INDENT}self.${plan.storage} = try ${decodeExpression(plan)}`,
		)
	}

	lines.push(`${INDENT}}`, '')
	lines.push(
		`${INDENT}public func encode(to encoder: any ${context.builtin('Encoder')}) throws {`,
		`${INDENT}${INDENT}var container = encoder.container(keyedBy: CodingKeys.self)`,
	)

	for (const plan of plans) {
		lines.push(`${INDENT}${INDENT}try ${encodeStatement(plan)}`)
	}

	lines.push(`${INDENT}}`, '}')

	return lines
}

function memberwiseInit(plans: PropertyPlan[]): string[] {
	const parameters = plans.map((plan) => {
		let fallback = ''

		if (plan.defaultLiteral !== undefined) {
			fallback = ` = ${plan.defaultLiteral}`
		} else if (plan.representation === 'field') {
			fallback = ' = .absent'
		} else if (plan.representation === 'optional' && !plan.required) {
			// A required nullable property has no default: the caller says it, as on Kotlin.
			fallback = ' = nil'
		}

		return `${plan.identifier}: ${plan.declaredType}${fallback}`
	})

	if (parameters.length === 0) {
		return [
			`${INDENT}public init() {}`,
		]
	}

	const lines = [
		`${INDENT}public init(`,
		...parameters.map(
			(parameter, index) =>
				`${INDENT}${INDENT}${parameter}${index < parameters.length - 1 ? ',' : ''}`,
		),
		`${INDENT}) {`,
	]

	for (const plan of plans) {
		lines.push(`${INDENT}${INDENT}self.${plan.storage} = ${plan.identifier}`)
	}

	lines.push(`${INDENT}}`)

	return lines
}

/** The right-hand side after `try`, reading one member. */
function decodeExpression(plan: PropertyPlan): string {
	const key = `.${plan.identifier}`
	const { coding } = plan
	const format = coding.format
	const mapped = (expression: string) =>
		coding.formatted && !format
			? `${expression}.map { ${coding.toValue('$0')} }`
			: expression

	if (plan.representation === 'field') {
		return format
			? `container.decodeField(${format}.self, forKey: ${key})`
			: mapped(`container.decodeField(${coding.wireType}.self, forKey: ${key})`)
	}

	const present = format
		? `container.decodeIfPresent(${format}.self, forKey: ${key})`
		: mapped(
				`container.decodeIfPresent(${coding.wireType}.self, forKey: ${key})`,
			)

	if (plan.defaultLiteral !== undefined) {
		return plan.nullable
			? `container.contains(${key}) ? ${present} : ${plan.defaultLiteral}`
			: `${present} ?? ${plan.defaultLiteral}`
	}

	if (plan.representation === 'optional') {
		return present
	}

	return format
		? `container.decode(${format}.self, forKey: ${key})`
		: coding.toValue(
				`container.decode(${coding.wireType}.self, forKey: ${key})`,
			)
}

/** The statement after `try`, writing one member. */
function encodeStatement(plan: PropertyPlan): string {
	const key = `.${plan.identifier}`
	const value = `self.${plan.storage}`
	const { coding } = plan
	const format = coding.format
	const wire = (expression: string) =>
		coding.formatted
			? `${expression}.map { ${coding.toWire('$0')} }`
			: expression

	switch (plan.representation) {
		case 'value':
			return format
				? `container.encode(${value}, format: ${format}.self, forKey: ${key})`
				: `container.encode(${coding.toWire(value)}, forKey: ${key})`
		case 'field':
			return format
				? `container.encode(${value}, format: ${format}.self, forKey: ${key})`
				: `container.encode(${wire(value)}, forKey: ${key})`
		case 'optional':
			if (plan.required) {
				// A required member that is `nil` is written as `null`.
				return `container.encode(${wire(value)}, forKey: ${key})`
			}

			return format
				? `container.encodeIfPresent(${value}, format: ${format}.self, forKey: ${key})`
				: `container.encodeIfPresent(${wire(value)}, forKey: ${key})`
	}
}

// MARK: Enums

/** An open enum: the known cases, `unknown`, and the raw value of each. */
export function openEnumSource(
	context: SwiftContext,
	typeName: string,
	schema: EnumSchema,
	named: NamedSchema | undefined,
	labelNamespace: string,
	indent = '',
	members: string[] = [],
): string[] {
	const cases = context.enumCases(schema)
	const rawType = context.builtin(
		schema.valueType === 'integer' ? 'Int' : 'String',
	)
	const inner = `${indent}${INDENT}`
	const lines = [
		...(named ? preamble(named) : []),
		`${indent}public enum ${typeName}: ${context.builtin('OpenEnum')} {`,
	]

	for (const name of cases) {
		lines.push(`${inner}case ${escapeIdentifier(name)}`)
	}

	lines.push(
		`${inner}/// A value this build does not know, kept as it came.`,
		`${inner}case unknown(${rawType})`,
		'',
		`${inner}public static let knownCases: [${typeName}] = [${cases.map((name) => `.${escapeIdentifier(name)}`).join(', ')}]`,
	)

	if (schema.fallback !== undefined) {
		const index = schema.values.indexOf(schema.fallback)
		const fallbackCase = cases[index]

		if (fallbackCase !== undefined) {
			lines.push(
				'',
				`${inner}/// The value an unknown one is read as (\`x-fallback\`).`,
				`${inner}public static let fallback: ${typeName} = .${escapeIdentifier(fallbackCase)}`,
				'',
				`${inner}/// The value itself when known, else \`fallback\`.`,
				`${inner}public var resolved: ${typeName} { resolved(fallback: .fallback) }`,
			)
		}
	}

	lines.push(
		'',
		`${inner}public var rawValue: ${rawType} {`,
		`${inner}${INDENT}switch self {`,
	)

	schema.values.forEach((value, index) => {
		lines.push(
			`${inner}${INDENT}case .${escapeIdentifier(cases[index]!)}: ${context.rawValueLiteral(value)}`,
		)
	})

	lines.push(
		`${inner}${INDENT}case .unknown(let rawValue): rawValue`,
		`${inner}${INDENT}}`,
		`${inner}}`,
		'',
		`${inner}/// The i18n key of the value's label; an unknown value's is \`OpenEnumLabel.unknownKey\`.`,
		`${inner}public var labelKey: ${context.builtin('String')} {`,
		`${inner}${INDENT}switch self {`,
	)

	for (const name of cases) {
		lines.push(
			`${inner}${INDENT}case .${escapeIdentifier(name)}: ${stringLiteral(enumLabelKey(labelNamespace, typeName, name))}`,
		)
	}

	lines.push(
		`${inner}${INDENT}case .unknown: ${context.builtin('OpenEnumLabel')}.unknownKey`,
		`${inner}${INDENT}}`,
		`${inner}}`,
	)

	if (members.length > 0) {
		lines.push(
			'',
			...members.map((line) => (line === '' ? '' : `${inner}${line}`)),
		)
	}

	lines.push(`${indent}}`)

	return lines
}

// MARK: Unions

function unionSource(
	context: SwiftContext,
	declaration: Declaration,
	schema: UnionSchema,
): string[] {
	const { typeName, named, side } = declaration
	const cases = context.unionCaseNames(schema)
	const jsonValue = context.builtin('JSONValue')
	const decoder = context.builtin('Decoder')
	const encoder = context.builtin('Encoder')
	const lines = [
		...preamble(named),
		`public enum ${typeName}: ${valueConformances(context)} {`,
	]

	schema.variants.forEach(({ schema: variant }, index) => {
		lines.push(
			`${INDENT}case ${escapeIdentifier(cases[index]!)}(${context.elementType(variant, side)})`,
		)
	})

	lines.push(
		`${INDENT}/// A value no variant this build knows matches, kept as it came.`,
		`${INDENT}case unknown(${jsonValue})`,
		'',
		`${INDENT}public init(from decoder: any ${decoder}) throws {`,
	)

	const inner = `${INDENT}${INDENT}`

	if (schema.discriminator) {
		lines.push(
			`${inner}switch try? decoder.discriminatorValue(forKey: ${stringLiteral(schema.discriminator.property)}) {`,
		)

		schema.variants.forEach(({ schema: variant }, index) => {
			if (variant.kind !== 'ref') {
				return
			}

			const values = schema
				.discriminator!.mapping.filter((entry) => entry.schema === variant.name)
				.map((entry) => stringLiteral(entry.value))

			if (values.length === 0) {
				return
			}

			lines.push(
				`${inner}case ${values.join(', ')}: self = .${escapeIdentifier(cases[index]!)}(try ${variantDecode(context, variant, side)})`,
			)
		})

		lines.push(
			`${inner}default: self = .unknown(try ${jsonValue}(from: decoder))`,
			`${inner}}`,
		)
	} else {
		schema.variants.forEach(({ schema: variant }, index) => {
			lines.push(
				// An open enum reads any value, so it takes only the ones it knows
				// and leaves the rest to the variants after it.
				context.resolve(variant).target.kind === 'enum' &&
					context.isNominal(variant)
					? `${inner}if let value = try? ${variantDecode(context, variant, side)}, value.isKnown {`
					: `${inner}if let value = try? ${variantDecode(context, variant, side)} {`,
				`${inner}${INDENT}self = .${escapeIdentifier(cases[index]!)}(value)`,
				`${inner}${INDENT}return`,
				`${inner}}`,
			)
		})
		lines.push(`${inner}self = .unknown(try ${jsonValue}(from: decoder))`)
	}

	lines.push(
		`${INDENT}}`,
		'',
		`${INDENT}public func encode(to encoder: any ${encoder}) throws {`,
		`${inner}switch self {`,
	)

	schema.variants.forEach(({ schema: variant }, index) => {
		lines.push(
			`${inner}case .${escapeIdentifier(cases[index]!)}(let value): ${variantEncode(context, variant, side)}`,
		)
	})

	lines.push(
		`${inner}case .unknown(let value): try value.encode(to: encoder)`,
		`${inner}}`,
		`${INDENT}}`,
		'}',
	)

	if (
		schema.variants.every((variant) => isScalar(context, variant.schema)) &&
		schema.variants.length > 0
	) {
		lines.push(...scalarUnionDescription(context, typeName, schema, cases))
	}

	return lines
}

/** Reads one variant from the union's own decoder. */
function variantDecode(
	context: SwiftContext,
	variant: Schema,
	side: Declaration['side'],
): string {
	if (context.isNominal(variant) && !context.resolve(variant).nullable) {
		return `${context.baseType(variant, side)}(from: decoder)`
	}

	const coding = context.elementCoding(variant, side)
	const read = `decoder.singleValueContainer().decode(${coding.wireType}.self)`

	return coding.formatted ? coding.toValue(read) : read
}

function variantEncode(
	context: SwiftContext,
	variant: Schema,
	side: Declaration['side'],
): string {
	if (context.isNominal(variant) && !context.resolve(variant).nullable) {
		return 'try value.encode(to: encoder)'
	}

	const coding = context.elementCoding(variant, side)

	return `var container = encoder.singleValueContainer(); try container.encode(${coding.toWire('value')})`
}

/** A union of scalars is written in a query or a header as its value's text. */
function scalarUnionDescription(
	context: SwiftContext,
	typeName: string,
	schema: UnionSchema,
	cases: string[],
): string[] {
	const request = context.builtin('HTTPRequest')
	const lines = [
		'',
		`extension ${typeName}: ${context.builtin('CustomStringConvertible')} {`,
		`${INDENT}/// The value as a query, a header or a path writes it.`,
		`${INDENT}public var description: ${context.builtin('String')} {`,
		`${INDENT}${INDENT}switch self {`,
	]

	schema.variants.forEach(({ schema: variant }, index) => {
		const nullable = context.resolve(variant).nullable
		const text = nullable
			? `value.map { ${scalarText(context, '$0', variant)} } ?? "null"`
			: scalarText(context, 'value', variant)

		lines.push(
			`${INDENT}${INDENT}case .${escapeIdentifier(cases[index]!)}(let value): ${text}`,
		)
	})

	lines.push(
		`${INDENT}${INDENT}case .unknown(let value):`,
		`${INDENT}${INDENT}${INDENT}value.stringValue ?? value.integerValue.map { ${context.builtin('String')}($0) }`,
		`${INDENT}${INDENT}${INDENT}${INDENT}?? value.doubleValue.map { ${request}.queryValue($0) } ?? value.boolValue.map { ${context.builtin('String')}($0) } ?? "null"`,
		`${INDENT}${INDENT}}`,
		`${INDENT}}`,
		'}',
	)

	return lines
}

// MARK: Aliases

function aliasSource(
	context: SwiftContext,
	declaration: Declaration,
): string[] {
	const { named, side, typeName } = declaration

	return [
		...preamble(named),
		`public typealias ${typeName} = ${context.baseType(named.schema, side)}`,
	]
}
