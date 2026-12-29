import { KotlinGeneration } from './kotlin-generation.js'
import { planProperties } from './kotlin-properties.js'
import { tagApiName, unionCaseNames } from './kotlin-schemas.js'
import {
	escapeIdentifier,
	indentLines,
	kdoc,
	stringLiteral,
} from './kotlin-syntax.js'
import { type KotlinTypes, RUNTIME } from './kotlin-types.js'
import type { KotlinPluginOptions } from './options.js'
import {
	bodyIdentifier,
	bodyType,
	functionParameter,
	orderedParameters,
	resultSerializer,
	resultType,
	unsupportedBodyReason,
} from './plugin-client.js'
import { deprecatedAnnotation } from './plugin-types.js'

import { type QueryHelper, queryHelpers } from '@/model/query-helpers.js'
import type {
	MoldaDocument,
	Operation,
	PaginationStep,
	Parameter,
	Tag,
} from '@/model/types.js'
import {
	definePlugin,
	type GeneratedFile,
	type Logger,
	type Plugin,
} from '@/plugin/types.js'

const INDENT = '    '
const QUERY = 'com.turystack.molda.query'

/** A local name no parameter takes: `base`, else `base` with `page` in front. */
function freeName(base: string, taken: Set<string>): string {
	let name = base

	while (taken.has(name)) {
		name = `page${name.charAt(0).toUpperCase()}${name.slice(1)}`
	}

	taken.add(name)

	return name
}

class HelperWriter {
	constructor(
		private readonly types: KotlinTypes,
		private readonly tag: Tag,
	) {}

	private query(name: string): string {
		return this.types.use(`${QUERY}.${name}`)
	}

	/** `name = value` for each parameter, path and required ones first, the body where the function takes it. */
	private call(
		operation: Operation,
		body: string | undefined,
		value: (parameter: Parameter) => string = (parameter) =>
			escapeIdentifier(parameter.name),
	): string {
		const { leading, trailing } = orderedParameters(operation)
		const argument = (parameter: Parameter) =>
			`${escapeIdentifier(parameter.name)} = ${value(parameter)}`
		const callArguments = [
			...leading.map(argument),
			...(body
				? [
						`${bodyIdentifier(operation)} = ${body}`,
					]
				: []),
			...trailing.map(argument),
		]

		return `${escapeIdentifier(operation.name)}(${callArguments.join(', ')})`
	}

	/**
	 * `QueryKey(listOf("role", "getConsoleRoles"), mapOf("limit" to limit))`:
	 * path and query parameters by wire name (the first of a repeated wire
	 * name), as the request writes them; a required nullable one that is
	 * `null` is `null` on the wire, so it is written as `Field.Null`.
	 */
	private key(path: string[], parameters: Parameter[]): string {
		const seen = new Set<string>()
		const entries: string[] = []

		for (const parameter of parameters) {
			if (parameter.location === 'header' || seen.has(parameter.wireName)) {
				continue
			}

			seen.add(parameter.wireName)

			const identifier = escapeIdentifier(parameter.name)
			const nullableRequired =
				parameter.required &&
				this.types.typeOf(parameter.schema, 'request').nullable
			const value = nullableRequired
				? `(${identifier} ?: ${this.types.runtime('Field')}.Null)`
				: identifier

			entries.push(`${stringLiteral(parameter.wireName)} to ${value}`)
		}

		const list = `listOf(${path.map(stringLiteral).join(', ')})`

		return entries.length > 0
			? `${this.query('QueryKey')}(${list}, mapOf(${entries.join(', ')}))`
			: `${this.query('QueryKey')}(${list})`
	}

	private declarations(parameters: Parameter[]): string[] {
		return parameters.map(
			(parameter) => functionParameter(this.types, parameter).declaration,
		)
	}

	private signature(
		helper: QueryHelper,
		parameters: string[],
		returnType: string,
	): string {
		const list =
			parameters.length > 0
				? `\n${parameters.map((parameter) => `${INDENT}${parameter},`).join('\n')}\n`
				: ''

		return `${deprecated(helper.operation)}public fun ${tagApiName(this.tag)}.${escapeIdentifier(helper.name)}(${list}): ${returnType}`
	}

	render(helper: QueryHelper): string {
		switch (helper.kind) {
			case 'query':
				return this.renderQuery(helper)
			case 'infinite':
				return this.renderInfinite(helper)
			case 'mutation':
				return this.renderMutation(helper)
		}
	}

	private renderQuery(helper: QueryHelper): string {
		const { operation } = helper
		const { leading, trailing } = orderedParameters(operation)
		const value = resultType(this.types, operation)
		// The answer's serializer, so a persisting `QueryClient` can keep it.
		const serializer = resultSerializer(this.types, operation)
		const documentation = kdoc(
			[
				`[${escapeIdentifier(operation.name)}] as a read a \`QueryClient\` caches under \`${helper.keyPath.join('/')}\` and its parameters.`,
			],
			'',
		)

		return `${documentation}${this.signature(
			helper,
			this.declarations([
				...leading,
				...trailing,
			]),
			`${this.query('QueryRequest')}<${value}>`,
		)} =\n${INDENT}${this.query('QueryRequest')}(${this.key(helper.keyPath, operation.parameters)}${serializer ? `, ${serializer}` : ''}) { ${this.call(operation, undefined)} }\n`
	}

	/**
	 * A walk from a page to a value: properties read through safe calls once
	 * a step may be `null`, a union variant through `as?` and its `value`.
	 */
	private walk(
		steps: PaginationStep[],
		page: string,
	): {
		expression: string
		nullable: boolean
	} {
		const index = this.types.index
		let expression = page
		let nullable = false

		for (const step of steps) {
			const named = index.byName.get(step.schema)!

			if (step.kind === 'variant') {
				const union = named.schema

				if (union.kind !== 'union') {
					throw new Error(`${step.schema} is not a union`)
				}

				const position = union.variants.findIndex(
					(variant) => variant.name === step.variant,
				)
				const caseName = unionCaseNames(union)[position]!
				const className = this.types.local(
					index.className(named.name, 'response'),
				)

				expression = `(${expression} as? ${className}.${caseName})?.value`
				nullable = true
				continue
			}

			if (named.schema.kind !== 'object') {
				throw new Error(`${step.schema} is not an object`)
			}

			const plan = planProperties(
				named.schema.properties,
				named.name,
				'response',
				this.types,
			).find((candidate) => candidate.property.wireName === step.wireName)

			if (!plan) {
				throw new Error(`${step.schema} has no property ${step.wireName}`)
			}

			expression = `${expression}${nullable ? '?.' : '.'}${plan.identifier}`

			if (plan.form === 'field') {
				expression = `${expression}${nullable ? '?.' : '.'}${this.types.file.useFunction(`${RUNTIME}.valueOrNull`)}()`
				nullable = true
			} else if (plan.nullable) {
				nullable = true
			}
		}

		return {
			expression,
			nullable,
		}
	}

	private renderInfinite(helper: QueryHelper): string {
		const { operation } = helper
		const pagination = operation.pagination!
		const isCursor = (parameter: Parameter) =>
			parameter.name === pagination.cursorParameter
		const cursorParameter = operation.parameters.find(isCursor)!
		const { leading, trailing } = orderedParameters(operation)
		const page = resultType(this.types, operation)
		const itemsStep = pagination.itemsPath[0]!
		const owner = this.types.index.byName.get(itemsStep.schema)!
		const itemsSchema =
			owner.schema.kind === 'object' && itemsStep.kind === 'property'
				? owner.schema.properties.find(
						(property) => property.wireName === itemsStep.wireName,
					)?.schema
				: undefined
		const itemsTarget = itemsSchema
			? this.types.index.resolve(itemsSchema).schema
			: undefined

		if (itemsTarget?.kind !== 'array') {
			throw new Error(`${operation.id}: the items of its pages are not a list`)
		}

		const item = this.types.argument(
			this.types.typeOf(itemsTarget.items, 'response'),
		)
		const taken = new Set(
			operation.parameters.map((parameter) => parameter.name),
		)
		const cursor = freeName('cursor', taken)
		const response = freeName('response', taken)
		const field = this.types.runtime('Field')
		const cursorIsField =
			!cursorParameter.required &&
			this.types.typeOf(cursorParameter.schema, 'request').nullable
		const cursorValue = cursorIsField
			? `${cursor}?.let { ${field}.Value(it) } ?: ${field}.Absent`
			: cursor
		const call = this.call(operation, undefined, (parameter) =>
			isCursor(parameter) ? cursorValue : escapeIdentifier(parameter.name),
		)
		const nextCursor = this.walk(pagination.nextCursorPath, response)
		const items = this.walk(pagination.itemsPath, response)
		const documentation = kdoc(
			[
				`[${escapeIdentifier(operation.name)}] a page at a time, by its \`${pagination.cursor}\` cursor: the pages a \`QueryClient\` caches under \`${helper.keyPath.join('/')}\` and its parameters.`,
			],
			'',
		)
		const body = [
			`${this.key(
				helper.keyPath,
				operation.parameters.filter((parameter) => !isCursor(parameter)),
			)},`,
			`{ ${cursor} -> ${call} },`,
			`{ ${response} -> ${nextCursor.expression} },`,
			`{ ${response} -> ${items.expression}${items.nullable ? '.orEmpty()' : ''} },`,
			// The page's serializer, so a persisting `QueryClient` can keep the loaded pages.
			`pageSerializer = ${resultSerializer(this.types, operation)!},`,
		]

		return `${documentation}${this.signature(
			helper,
			this.declarations(
				[
					...leading,
					...trailing,
				].filter((parameter) => !isCursor(parameter)),
			),
			`${this.query('InfiniteQueryRequest')}<${page}, ${item}>`,
		)} =\n${INDENT}${this.query('InfiniteQueryRequest')}(\n${indentLines(body.join('\n'), `${INDENT}${INDENT}`)}\n${INDENT})\n`
	}

	private renderMutation(helper: QueryHelper): string {
		const { operation } = helper
		const { leading, trailing } = orderedParameters(operation)
		const output = resultType(this.types, operation)
		const input = operation.body
			? bodyType(this.types, operation.body)
			: this.types.use('kotlin.Unit')
		const invalidates = helper.invalidatesParameter!
		const queryKey = this.query('QueryKey')
		const defaults = `listOf(${helper
			.invalidates!.map(
				(path) => `${queryKey}(${path.map(stringLiteral).join(', ')})`,
			)
			.join(', ')})`
		const taken = new Set([
			...operation.parameters.map((parameter) => parameter.name),
			invalidates,
		])
		const inputName = operation.body ? freeName('body', taken) : undefined
		const call = this.call(operation, inputName)
		const lambda = inputName ? `{ ${inputName} -> ${call} }` : `{ ${call} }`
		const documentation = kdoc(
			[
				`[${escapeIdentifier(operation.name)}] as a write a \`QueryClient\` sends${operation.body ? ', its body the input' : ''}. Once it succeeds, the reads under \`${invalidates}\` are fetched again: \`${helper.invalidates!.map((path) => path.join('/')).join('`, `')}\` unless told otherwise.`,
			],
			'',
		)

		return `${documentation}${this.signature(
			helper,
			[
				...this.declarations([
					...leading,
					...trailing,
				]),
				`${escapeIdentifier(invalidates)}: ${this.types.use('kotlin.collections.List')}<${queryKey}> = ${defaults}`,
			],
			`${this.query('MutationRequest')}<${input}, ${output}>`,
		)} =\n${INDENT}${this.query('MutationRequest')}(${escapeIdentifier(invalidates)}) ${lambda}\n`
	}
}

/** `@Deprecated` on a helper whose operation is; the call inside it is the deprecated use, so it is suppressed there. */
function deprecated(operation: Operation): string {
	return operation.deprecated
		? `${deprecatedAnnotation('')}@Suppress("DEPRECATION")\n`
		: ''
}

function renderTagHelpers(
	types: KotlinTypes,
	tag: Tag,
	helpers: QueryHelper[],
): string {
	const writer = new HelperWriter(types, tag)

	return helpers.map((helper) => writer.render(helper)).join('\n')
}

/**
 * `molda/kotlin-query`: the server-state helpers, as extensions of each
 * `<Tag>Api` in `<Tag>ApiQueries.kt`: `<operation>Query(…)` (a
 * `QueryRequest`) per GET, `<operation>InfiniteQuery(…)` (an
 * `InfiniteQueryRequest`) per paginated GET and `<operation>Mutation(…)` (a
 * `MutationRequest` that invalidates the tag) per write. The code needs
 * `molda-query` beside `molda-runtime`; the app owns the `QueryClient`.
 */
export function pluginKotlinQuery(options: KotlinPluginOptions): Plugin {
	return definePlugin({
		generate(document, context) {
			return generateKotlinQuery(document, options, context.logger)
		},
		name: 'molda/kotlin-query',
	})
}

function generateKotlinQuery(
	document: MoldaDocument,
	options: KotlinPluginOptions,
	logger: Logger,
): GeneratedFile[] {
	const generation = new KotlinGeneration(document, options)
	const files: GeneratedFile[] = []

	for (const tag of document.tags) {
		const file = generation.newFile()
		const types = generation.typesFor(file)
		const helpers = queryHelpers(document, tag).filter((helper) => {
			const body = helper.operation.body
			const reason = body ? unsupportedBodyReason(types, body) : undefined

			if (reason !== undefined) {
				logger.warn(
					`molda/kotlin-query: ${helper.operation.id} has no ${helper.name}: its function cannot be called (${reason})`,
				)
			}

			return reason === undefined
		})

		if (helpers.length === 0) {
			continue
		}

		files.push({
			content: file.render(renderTagHelpers(types, tag, helpers)),
			path: generation.filePath(`${tagApiName(tag)}Queries`),
		})
	}

	return generation.sorted(files)
}
