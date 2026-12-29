import { KotlinGeneration } from './kotlin-generation.js'
import { planProperties } from './kotlin-properties.js'
import { type Shape, unionCaseNames } from './kotlin-schemas.js'
import { indentLines, kdoc, stringLiteral } from './kotlin-syntax.js'
import { type KotlinTypes, RUNTIME } from './kotlin-types.js'
import type { KotlinPluginOptions } from './options.js'
import { ValidationRules } from './validation-rules.js'

import type { NamedSchema, ObjectSchema, UnionSchema } from '@/model/types.js'
import {
	definePlugin,
	type GeneratedFile,
	type Plugin,
} from '@/plugin/types.js'

const INDENT = '    '

function objectRules(
	types: KotlinTypes,
	named: NamedSchema,
	schema: ObjectSchema,
	shape: Shape,
): string[] {
	const rules = new ValidationRules(types)

	return planProperties(schema.properties, named.name, shape, types).flatMap(
		(plan) => {
			const value =
				plan.form === 'field'
					? `this.${plan.identifier}.${types.file.useFunction(`${RUNTIME}.valueOrNull`)}()`
					: `this.${plan.identifier}`
			const nullable = plan.form === 'field' || plan.nullable

			return rules.rules(
				plan.property.schema,
				value,
				stringLiteral(plan.property.wireName),
				nullable,
				shape,
			)
		},
	)
}

function unionRules(
	types: KotlinTypes,
	schema: UnionSchema,
	shape: Shape,
	className: string,
): string[] {
	const rules = new ValidationRules(types)
	const cases = unionCaseNames(schema)
	const branches = schema.variants.flatMap(({ schema: variant }, index) => {
		const lines = rules.rules(variant, 'this.value', 'null', false, shape)

		if (lines.length === 0) {
			return []
		}

		const caseName = `${types.local(className)}.${cases[index]}`
		const body =
			lines.length === 1 && !lines[0]!.includes('\n')
				? lines[0]!
				: `{\n${indentLines(lines.join('\n'), INDENT)}\n}`

		return [
			`is ${caseName} -> ${body}`,
		]
	})

	if (branches.length === 0) {
		return []
	}

	return [
		`when (this) {\n${indentLines(
			[
				...branches,
				`else -> ${types.use('kotlin.Unit')}`,
			].join('\n'),
			INDENT,
		)}\n}`,
	]
}

function renderRules(
	types: KotlinTypes,
	named: NamedSchema,
	shape: Shape,
): string | undefined {
	const schema = named.schema
	const className = types.index.className(named.name, shape)
	let lines: string[]

	if (schema.kind === 'object') {
		lines = objectRules(types, named, schema, shape)
	} else if (schema.kind === 'union') {
		lines = unionRules(types, schema, shape, className)
	} else {
		return undefined
	}

	const documentation = kdoc(
		[
			`The rules of [${className}], one runtime helper call per constrained property, called by its \`validate\`.`,
		],
		'',
	)
	const body =
		lines.length > 0
			? indentLines(lines.join('\n'), INDENT)
			: `${INDENT}// No rule: every value of this type is valid.`

	return `${documentation}internal fun ${types.local(className)}.validateSchema(context: ${types.runtime('ValidationContext')}) {\n${body}\n}\n`
}

/**
 * `molda/kotlin-validation`: `<Name>Validation.kt` for every object and
 * union class, the body of its `Validatable.validate` (the types plugin
 * declares the interface and delegates to it, so list it with
 * `validation: true`): the constraints of each property as runtime rule
 * calls, Zod's issue codes and params. `Validation.safeParse(value)` runs
 * them.
 */
export function pluginKotlinValidation(options: KotlinPluginOptions): Plugin {
	return definePlugin({
		generate(document) {
			const generation = new KotlinGeneration(document, options)
			const files: GeneratedFile[] = []

			for (const named of document.schemas) {
				const shapes: Shape[] = [
					'response',
				]

				if (generation.index.requestVariants.has(named.name)) {
					shapes.push('request')
				}

				for (const shape of shapes) {
					const file = generation.newFile()
					const source = renderRules(generation.typesFor(file), named, shape)

					if (source === undefined) {
						continue
					}

					files.push({
						content: file.render(source),
						path: generation.filePath(
							`${generation.index.className(named.name, shape)}Validation`,
						),
					})
				}
			}

			return generation.sorted(files)
		},
		name: 'molda/kotlin-validation',
	})
}
