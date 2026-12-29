import { KotlinGeneration } from './kotlin-generation.js'
import { planProperties } from './kotlin-properties.js'
import { enumCaseNames, type Shape, unionCaseNames } from './kotlin-schemas.js'
import { kdoc, longLiteral, stringLiteral } from './kotlin-syntax.js'
import type { KotlinTypes } from './kotlin-types.js'
import type { KotlinPluginOptions } from './options.js'

import { enumLabelKey } from '@/model/labels.js'
import type {
	EnumSchema,
	NamedSchema,
	ObjectSchema,
	UnionSchema,
} from '@/model/types.js'
import {
	definePlugin,
	type GeneratedFile,
	type Plugin,
} from '@/plugin/types.js'

const INDENT = '    '

/** `@Deprecated("…")`, with the document's reason when it gives one. */
export function deprecatedAnnotation(indent: string, reason?: string): string {
	const message = reason ?? 'Deprecated in the API document.'

	return `${indent}@Deprecated(${stringLiteral(message)})\n`
}

/**
 * An open enum: one `data object` per value, `Unknown(raw)` for any other,
 * and the runtime serializer that keeps an unknown value as it came. With an
 * `x-fallback`, `resolved()` reads an unknown value as the fallback.
 */
export function renderOpenEnum(
	types: KotlinTypes,
	name: string,
	schema: Pick<EnumSchema, 'cases' | 'values' | 'valueType' | 'fallback'>,
	documentation: string[],
	deprecated: boolean,
	labelNamespace: string,
	members: string[] = [],
): string {
	const cases = enumCaseNames(schema.cases)
	const scoped = types.within([
		...cases,
		'Serializer',
		'Unknown',
		'Companion',
	])
	const isInteger = schema.valueType === 'integer'
	const raw = scoped.use(isInteger ? 'kotlin.Long' : 'kotlin.String')
	const openEnum = `${scoped.runtime('OpenEnum')}<${raw}>`
	const unknown = `${scoped.runtime('OpenEnumUnknown')}<${raw}>`
	const serializer = scoped.runtime(
		isInteger ? 'IntegerOpenEnumSerializer' : 'StringOpenEnumSerializer',
	)
	const literal = (value: string | number): string =>
		isInteger ? longLiteral(Number(value)) : stringLiteral(String(value))
	const text = scoped.use('kotlin.String')
	const body: string[] = schema.values.map(
		(value, index) =>
			`${INDENT}public data object ${cases[index]} : ${name} {\n${INDENT}${INDENT}override val raw: ${raw} = ${literal(value)}\n${INDENT}${INDENT}override val labelKey: ${text} = ${stringLiteral(enumLabelKey(labelNamespace, name, schema.cases[index]!.name))}\n${INDENT}}`,
	)

	body.push(
		`${kdoc(
			[
				'A value this version of the document does not list, kept as it came.',
			],
			INDENT,
		)}${INDENT}public data class Unknown(override val raw: ${raw}) : ${name}, ${unknown}`,
	)

	if (schema.fallback !== undefined) {
		const fallbackIndex = schema.values.indexOf(schema.fallback)

		if (fallbackIndex !== -1) {
			body.push(
				`${kdoc(
					[
						`This value when it is known, else ${cases[fallbackIndex]}: the document's \`x-fallback\`.`,
					],
					INDENT,
				)}${INDENT}public fun resolved(): ${name} = if (isKnown) this else ${cases[fallbackIndex]}`,
			)
		}
	}

	body.push(
		`${INDENT}public object Serializer : ${serializer}<${name}>(\n${INDENT}${INDENT}${stringLiteral(`${types.file.packageName}.${name}`)},\n${INDENT}${INDENT}listOf(${cases.join(', ')}),\n${INDENT}${INDENT}::Unknown,\n${INDENT})`,
	)
	body.push(
		...(members.some((member) => member.includes('companion object'))
			? members
			: [
					...members,
					// The options of `pluginKotlinNativeUI` extend it: `OrderStatus.options`, as on Swift.
					`${INDENT}public companion object`,
				]),
	)

	return `${kdoc(documentation, '')}@${types.use('kotlinx.serialization.Serializable')}(with = ${name}.Serializer::class)\n${deprecated ? deprecatedAnnotation('') : ''}public sealed interface ${name} : ${openEnum} {\n${body.join('\n\n')}\n}\n`
}

/** Delegation to the rules `pluginKotlinValidation` writes for the class. */
function validateMember(types: KotlinTypes, indent: string): string {
	return `${indent}override fun validate(context: ${types.runtime('ValidationContext')}): ${types.use('kotlin.Unit')} = validateSchema(context)`
}

function renderObject(
	types: KotlinTypes,
	named: NamedSchema,
	schema: ObjectSchema,
	shape: Shape,
	validation: boolean,
): string {
	const className = types.index.className(named.name, shape)
	const plans = planProperties(schema.properties, named.name, shape, types)
	const serializable = types.use('kotlinx.serialization.Serializable')
	const documentation = [
		named.description ?? named.schema.description ?? '',
	]

	if (className !== named.name) {
		const left = schema.properties
			.filter((property) => property.readOnly)
			.map((property) => `\`${property.wireName}\``)

		documentation.push(
			left.length > 0
				? `The request shape of [${named.name}]: without its readOnly properties (${left.join(', ')}), which only the server sends.`
				: `The request shape of [${named.name}]: what the client sends.`,
		)
	}

	const header = `${kdoc(documentation, '')}@${serializable}\n${named.deprecated || named.schema.deprecated ? deprecatedAnnotation('') : ''}`
	const supertypes = validation ? ` : ${types.runtime('Validatable')}` : ''

	if (plans.length === 0) {
		const members = [
			`${INDENT}override fun equals(other: ${types.use('kotlin.Any')}?): ${types.use('kotlin.Boolean')} = other is ${className}`,
			`${INDENT}override fun hashCode(): ${types.use('kotlin.Int')} = 0`,
			`${INDENT}override fun toString(): ${types.use('kotlin.String')} = ${stringLiteral(`${className}()`)}`,
		]

		if (validation) {
			members.push(validateMember(types, INDENT))
		}

		return `${header}public class ${className}${supertypes} {\n${members.join('\n\n')}\n}\n`
	}

	const parameters = plans.map((plan) => {
		const annotations: string[] = []

		// An absent optional writes no key: a `Field` left `Absent`, or a plain
		// optional left `null`. `MoldaJson` writes every other `null`, so a
		// required nullable property reaches the wire as `null`.
		if (
			plan.form === 'field' ||
			(plan.defaultValue === 'null' && plan.optional)
		) {
			const encodeDefault = types.use('kotlinx.serialization.EncodeDefault')

			annotations.push(`@${encodeDefault}(${encodeDefault}.Mode.NEVER)`)
			types.file.optIn('kotlinx.serialization.ExperimentalSerializationApi')
		}

		if (plan.form === 'value' && plan.type.serializer) {
			annotations.push(
				`@${serializable}(with = ${plan.type.serializer}::class)`,
			)
		}

		annotations.push(
			`@${types.use('kotlinx.serialization.SerialName')}(${stringLiteral(plan.property.wireName)})`,
		)

		const documentation = kdoc(
			[
				plan.property.schema.description ?? '',
			],
			INDENT,
		)
		const deprecated = plan.property.schema.deprecated
			? deprecatedAnnotation(INDENT)
			: ''
		const declaration = `public val ${plan.identifier}: ${plan.declaredType}${plan.defaultValue !== undefined ? ` = ${plan.defaultValue}` : ''}`

		return `${documentation}${deprecated}${annotations.map((annotation) => `${INDENT}${annotation}\n`).join('')}${INDENT}${declaration},`
	})
	const body = validation ? ` {\n${validateMember(types, INDENT)}\n}` : ''
	const holdsBytes = plans.some((plan) =>
		plan.declaredType.includes(types.use('kotlin.ByteArray')),
	)
	const suppress = holdsBytes ? '@Suppress("ArrayInDataClass")\n' : ''

	return `${header}${suppress}public data class ${className}(\n${parameters.join('\n')}\n)${supertypes}${body}\n`
}

function renderUnion(
	types: KotlinTypes,
	named: NamedSchema,
	schema: UnionSchema,
	shape: Shape,
	validation: boolean,
): string {
	const className = types.index.className(named.name, shape)
	const cases = unionCaseNames(schema)
	const scoped = types.within([
		...cases,
		'Serializer',
		'Unknown',
		'Companion',
	])
	const jsonElement = scoped.use('kotlinx.serialization.json.JsonElement')
	const body: string[] = []
	const variants: string[] = []

	for (const [index, { schema: variant }] of schema.variants.entries()) {
		const caseName = cases[index]!
		const type = scoped.typeOf(variant, shape)
		const values =
			variant.kind === 'ref' && schema.discriminator
				? schema.discriminator.mapping
						.filter((entry) => entry.schema === variant.name)
						.map((entry) => stringLiteral(entry.value))
				: []
		const discriminatorValues =
			values.length > 0 ? `listOf(${values.join(', ')})` : 'emptyList()'

		body.push(
			`${INDENT}public data class ${caseName}(public val value: ${scoped.argument(
				{
					...type,
					nullable: false,
				},
			)}) : ${className}`,
		)
		variants.push(
			`${INDENT}${INDENT}${INDENT}${scoped.runtime('UnionVariant')}<${className}, ${type.text}>(${discriminatorValues}, ${scoped.plainSerializerOf(type, shape)}, ::${caseName}) { (it as? ${caseName})?.value },`,
		)
	}

	body.push(
		`${kdoc(
			[
				'A value no documented variant reads, kept as it came.',
			],
			INDENT,
		)}${INDENT}public data class Unknown(override val raw: ${jsonElement}) : ${className}, ${scoped.runtime('OpenUnionUnknown')}`,
	)
	body.push(
		`${INDENT}override fun toJsonElement(): ${jsonElement} = ${scoped.runtime('MoldaJson')}.encodeToJsonElement(Serializer, this)`,
	)

	if (validation) {
		body.push(validateMember(scoped, INDENT))
	}

	const discriminator = schema.discriminator
		? stringLiteral(schema.discriminator.property)
		: 'null'

	body.push(
		`${INDENT}public object Serializer : ${scoped.runtime('OpenUnionSerializer')}<${className}>(\n${INDENT}${INDENT}${stringLiteral(`${types.file.packageName}.${className}`)},\n${INDENT}${INDENT}${discriminator},\n${INDENT}${INDENT}listOf(\n${variants.join('\n')}\n${INDENT}${INDENT}),\n${INDENT}${INDENT}::Unknown,\n${INDENT})`,
	)

	const rule = schema.discriminator
		? `The \`${schema.discriminator.property}\` property picks the variant; a value it does not list is [Unknown].`
		: 'The variants are tried in order and the first that reads wins; a value none reads is [Unknown].'
	const documentation = [
		named.description ?? named.schema.description ?? '',
		rule,
	]

	if (className !== named.name) {
		documentation.push(`The request shape of [${named.name}].`)
	}

	const supertypes = [
		types.runtime('OpenUnion'),
		...(validation
			? [
					types.runtime('Validatable'),
				]
			: []),
	].join(', ')

	return `${kdoc(documentation, '')}@${types.use('kotlinx.serialization.Serializable')}(with = ${className}.Serializer::class)\n${named.deprecated || named.schema.deprecated ? deprecatedAnnotation('') : ''}public sealed interface ${className} : ${supertypes} {\n${body.join('\n\n')}\n}\n`
}

function renderAlias(
	types: KotlinTypes,
	named: NamedSchema,
	shape: Shape,
): string {
	const type = types.typeOf(named.schema, shape)
	const name = types.index.className(named.name, shape)
	const documentation = [
		named.description ?? named.schema.description ?? '',
		name !== named.name ? `The request shape of [${named.name}].` : '',
	]

	return `${kdoc(documentation, '')}${named.deprecated || named.schema.deprecated ? deprecatedAnnotation('') : ''}public typealias ${name} = ${type.text}${type.nullable ? '?' : ''}\n`
}

/** The source of the class `named` declares in `shape`. */
function renderNamed(
	types: KotlinTypes,
	named: NamedSchema,
	shape: Shape,
	validation: boolean,
): string {
	const schema = named.schema

	switch (schema.kind) {
		case 'object':
			return renderObject(types, named, schema, shape, validation)
		case 'union':
			return renderUnion(types, named, schema, shape, validation)
		case 'enum':
			return renderOpenEnum(
				types,
				named.name,
				schema,
				[
					named.description ?? named.schema.description ?? '',
				],
				named.deprecated === true || schema.deprecated === true,
				named.labelNamespace ?? 'default',
			)
		default:
			return renderAlias(types, named, shape)
	}
}

/**
 * `molda/kotlin-types`: one file per named schema. An object is a
 * `@Serializable data class` (wire names through `@SerialName`), an enum an
 * open enum, a union an open union, any other schema a `typealias`; a
 * schema whose request shape differs gets `<Name>Request` too.
 */
export function pluginKotlinTypes(options: KotlinPluginOptions): Plugin {
	return definePlugin({
		generate(document) {
			const generation = new KotlinGeneration(document, options)
			const files: GeneratedFile[] = []
			const validation = options.validation === true

			for (const named of document.schemas) {
				const shapes: Shape[] = [
					'response',
				]

				if (generation.index.requestVariants.has(named.name)) {
					shapes.push('request')
				}

				for (const shape of shapes) {
					const file = generation.newFile()
					const types = generation.typesFor(file)
					const source = renderNamed(types, named, shape, validation)
					const className = generation.index.className(named.name, shape)

					files.push({
						content: file.render(source),
						path: generation.filePath(className),
					})
				}
			}

			return generation.sorted(files)
		},
		name: 'molda/kotlin-types',
	})
}
