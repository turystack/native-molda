import type { SwiftContext } from './context.js'
import {
	operationShape,
	type ParameterPlan,
	resultOf,
	unsupportedBody,
} from './generate-client.js'
import { docComment, escapeIdentifier, stringLiteral } from './naming.js'

import { type QueryHelper, queryHelpers } from '@/model/query-helpers.js'
import type { Operation, PaginationStep, Tag } from '@/model/types.js'
import type { GeneratedFile, Logger } from '@/plugin/types.js'

const INDENT = '    '

/** The server-state helpers of each tag as an extension of its API: `<directory>/Query/<Tag>Api+Query.swift`. */
export function generateQuery(
	context: SwiftContext,
	directory: string,
	logger: Logger,
): GeneratedFile[] {
	const files: GeneratedFile[] = []

	for (const tag of context.document.tags) {
		const helpers = queryHelpers(context.document, tag).filter((helper) => {
			const unsupported = helper.operation.body
				? unsupportedBody(context, helper.operation)
				: undefined

			if (unsupported) {
				logger.warn(
					`molda/swift-query: ${helper.operation.id} has no ${helper.name}: its method is unavailable (${unsupported})`,
				)
			}

			return unsupported === undefined
		})

		if (helpers.length === 0) {
			continue
		}

		files.push({
			content: tagSource(context, tag, helpers),
			path: `${directory}/Query/${context.tagTypeName(tag)}+Query.swift`,
		})
	}

	return files
}

function tagSource(
	context: SwiftContext,
	tag: Tag,
	helpers: QueryHelper[],
): string {
	const lines = [
		'import Foundation',
		'import MoldaQuery',
		'import MoldaRuntime',
		'',
		...docComment(
			`Server-state requests for the \`${tag.name}\` operations: values a \`QueryClient\` observes or sends, keyed under \`QueryKey("${tag.identifier}")\`.`,
		),
		`extension ${context.tagTypeName(tag)} {`,
	]

	helpers.forEach((helper, index) => {
		if (index > 0) {
			lines.push('')
		}

		lines.push(...helperSource(context, helper).map(indent))
	})

	lines.push('}', '')

	return lines.join('\n')
}

function indent(line: string): string {
	return line === '' ? '' : `${INDENT}${line}`
}

function helperSource(context: SwiftContext, helper: QueryHelper): string[] {
	switch (helper.kind) {
		case 'query':
			return querySource(context, helper)
		case 'infinite':
			return infiniteSource(context, helper)
		case 'mutation':
			return mutationSource(context, helper)
	}
}

/** `deprecated` on a helper whose operation is, so calling the operation inside raises nothing. */
function header(operation: Operation, documentation: string): string[] {
	return [
		...docComment(documentation),
		...(operation.deprecated
			? [
					'@available(*, deprecated)',
				]
			: []),
	]
}

function declaration(plan: ParameterPlan, withFallback: boolean): string {
	return `${plan.declared}: ${plan.type}${withFallback ? plan.fallback : ''}`
}

/** An argument label: any keyword is one as it is, but `inout`, `var` and `let`. */
function argumentLabel(name: string): string {
	return name === 'inout' || name === 'var' || name === 'let'
		? `\`${name}\``
		: name
}

/** `label: value` for each plan, in signature order; the body argument goes where the method takes it. */
function callArguments(
	leading: ParameterPlan[],
	trailing: ParameterPlan[],
	body: string | undefined,
	value: (plan: ParameterPlan) => string = (plan) => plan.identifier,
): string {
	const argument = (plan: ParameterPlan) =>
		`${argumentLabel(plan.parameter.name)}: ${value(plan)}`

	return [
		...leading.map(argument),
		...(body
			? [
					body,
				]
			: []),
		...trailing.map(argument),
	].join(', ')
}

/**
 * The key: `QueryKey(["role", "getConsoleRoles"], ["limit": limit])`. Path
 * and query parameters by wire name (the first of a repeated wire name), as
 * the request writes them; a required nullable one that is `nil` is `null`
 * on the wire, so it is written as a `Field`.
 */
function keyExpression(
	context: SwiftContext,
	path: string[],
	plans: ParameterPlan[],
): string {
	const seen = new Set<string>()
	const entries: string[] = []

	for (const plan of plans) {
		if (
			plan.parameter.location === 'header' ||
			seen.has(plan.parameter.wireName)
		) {
			continue
		}

		seen.add(plan.parameter.wireName)

		const value =
			plan.holding === 'optional' && plan.parameter.required
				? `${context.builtin('Field')}(${plan.identifier})`
				: plan.identifier

		entries.push(`${stringLiteral(plan.parameter.wireName)}: ${value}`)
	}

	const pathLiteral = `[${path.map(stringLiteral).join(', ')}]`
	const queryKey = context.builtin('QueryKey')

	return entries.length > 0
		? `${queryKey}(${pathLiteral}, [${entries.join(', ')}])`
		: `${queryKey}(${pathLiteral})`
}

function querySource(context: SwiftContext, helper: QueryHelper): string[] {
	const { operation } = helper
	const shape = operationShape(context, operation)
	const value = resultOf(context, operation).type ?? context.builtin('Void')
	const parameters = [
		...shape.leading.map((plan) => declaration(plan, false)),
		...shape.trailing.map((plan) => declaration(plan, true)),
	]

	return [
		...header(
			operation,
			`\`${escapeIdentifier(operation.name)}\` as a read a \`QueryClient\` caches under \`${helper.keyPath.join('/')}\` and its parameters.`,
		),
		`public func ${escapeIdentifier(helper.name)}(${parameters.join(', ')}) -> ${context.builtin('QueryRequest')}<${value}> {`,
		`${INDENT}${context.builtin('QueryRequest')}(key: ${keyExpression(context, helper.keyPath, shape.plans)}) { try await self.${escapeIdentifier(operation.name)}(${callArguments(shape.leading, shape.trailing, undefined)}) }`,
		'}',
	]
}

/** A local name no parameter takes: `base`, else `base` with `page` in front. */
function freeName(base: string, taken: Set<string>): string {
	let name = base

	while (taken.has(name)) {
		name = `page${name.charAt(0).toUpperCase()}${name.slice(1)}`
	}

	taken.add(name)

	return name
}

/**
 * A walk from a page to a value, as closure statements: properties read
 * through optional chaining, a union variant matched with `guard case`. The
 * value is optional from the first optional step on.
 */
function walk(
	context: SwiftContext,
	steps: PaginationStep[],
	page: string,
	taken: Set<string>,
): {
	statements: string[]
	expression: string
	optional: boolean
} {
	const statements: string[] = []
	let expression = page
	let optional = false

	for (const step of steps) {
		const named = context.named(step.schema)

		if (step.kind === 'variant') {
			const union = named.schema

			if (union.kind !== 'union') {
				throw new Error(`${step.schema} is not a union`)
			}

			const variant = union.variants.find(
				(candidate) => candidate.name === step.variant,
			)!
			const binding = freeName(step.variant, taken)
			const payloadOptional =
				context.resolve(variant.schema).nullable &&
				variant.schema.kind !== 'unknown'

			statements.push(
				`guard case .${escapeIdentifier(step.variant)}(let ${escapeIdentifier(binding)})${optional ? '?' : ''} = ${expression} else { return nil }`,
			)
			expression = escapeIdentifier(binding)
			optional = payloadOptional
			continue
		}

		const plan = context
			.planProperties({
				named,
				side: 'full',
				typeName: named.name,
			})
			.find((candidate) => candidate.wireName === step.wireName)

		if (!plan) {
			throw new Error(`${step.schema} has no property ${step.wireName}`)
		}

		expression = `${expression}${optional ? '?' : ''}.${plan.identifier}`

		if (plan.representation === 'field') {
			expression = `${expression}.value`
			optional = true
		} else if (plan.representation === 'optional') {
			optional = true
		}
	}

	return {
		expression,
		optional,
		statements,
	}
}

/** `{ response in response.data }`, or `{ response in guard case … else { return nil }; return variant2.nextCursor }`. */
function closure(
	context: SwiftContext,
	steps: PaginationStep[],
	fallback: string | undefined,
	parameters: Set<string>,
): string {
	const taken = new Set(parameters)
	const response = freeName('response', taken)
	const { expression, optional, statements } = walk(
		context,
		steps,
		escapeIdentifier(response),
		taken,
	)
	const value =
		optional && fallback !== undefined
			? `${expression} ?? ${fallback}`
			: expression

	if (statements.length === 0) {
		return `{ ${response} in ${value} }`
	}

	return `{ ${response} in ${[
		...statements,
		`return ${value}`,
	].join('; ')} }`
}

function infiniteSource(context: SwiftContext, helper: QueryHelper): string[] {
	const { operation } = helper
	const pagination = operation.pagination!
	const shape = operationShape(context, operation)
	const isCursor = (plan: ParameterPlan) =>
		plan.parameter.name === pagination.cursorParameter
	const cursorPlan = shape.plans.find(isCursor)!
	const result = resultOf(context, operation)
	const page = result.type!
	const itemsStep = pagination.itemsPath[0]!
	const owner = context.named(itemsStep.schema)
	const itemsSchema =
		owner.schema.kind === 'object' && itemsStep.kind === 'property'
			? owner.schema.properties.find(
					(property) => property.wireName === itemsStep.wireName,
				)!.schema
			: undefined
	const itemsTarget = itemsSchema
		? context.resolve(itemsSchema).target
		: undefined

	if (itemsTarget?.kind !== 'array') {
		throw new Error(`${operation.id}: the items of its pages are not a list`)
	}

	const item = context.elementType(itemsTarget.items, 'full')
	const leading = shape.leading.filter((plan) => !isCursor(plan))
	const trailing = shape.trailing.filter((plan) => !isCursor(plan))
	const parameters = [
		...leading.map((plan) => declaration(plan, false)),
		...trailing.map((plan) => declaration(plan, true)),
	]
	const parameterNames = new Set(shape.plans.map((plan) => plan.identifier))
	const taken = new Set(parameterNames)
	const cursor = freeName('cursor', taken)
	const cursorValue =
		cursorPlan.holding === 'field'
			? `${cursor}.map { ${context.builtin('Field')}.value($0) } ?? .absent`
			: cursor
	const call = `try await self.${escapeIdentifier(operation.name)}(${callArguments(
		shape.leading,
		shape.trailing,
		undefined,
		(plan) => (isCursor(plan) ? cursorValue : plan.identifier),
	)})`
	const key = keyExpression(
		context,
		helper.keyPath,
		shape.plans.filter((plan) => !isCursor(plan)),
	)

	return [
		...header(
			operation,
			`\`${escapeIdentifier(operation.name)}\` a page at a time, by its \`${pagination.cursor}\` cursor: the pages a \`QueryClient\` caches under \`${helper.keyPath.join('/')}\` and its parameters.`,
		),
		`public func ${escapeIdentifier(helper.name)}(${parameters.join(', ')}) -> ${context.builtin('InfiniteQueryRequest')}<${page}, ${item}> {`,
		`${INDENT}${context.builtin('InfiniteQueryRequest')}(`,
		`${INDENT}${INDENT}key: ${key},`,
		`${INDENT}${INDENT}fetch: { ${cursor} in ${call} },`,
		`${INDENT}${INDENT}nextCursor: ${closure(context, pagination.nextCursorPath, undefined, parameterNames)},`,
		`${INDENT}${INDENT}items: ${closure(context, pagination.itemsPath, '[]', parameterNames)}`,
		`${INDENT})`,
		'}',
	]
}

function mutationSource(context: SwiftContext, helper: QueryHelper): string[] {
	const { operation } = helper
	const shape = operationShape(context, operation)
	const output = resultOf(context, operation).type ?? context.builtin('Void')
	const input = shape.bodyType ?? context.builtin('Void')
	const invalidates = helper.invalidatesParameter!
	const queryKey = context.builtin('QueryKey')
	const defaults = `[${helper
		.invalidates!.map(
			(path) => `${queryKey}(${path.map(stringLiteral).join(', ')})`,
		)
		.join(', ')}]`
	const parameters = [
		...shape.leading.map((plan) => declaration(plan, false)),
		...shape.trailing.map((plan) => declaration(plan, true)),
		`${invalidates}: [${queryKey}] = ${defaults}`,
	]
	const taken = new Set([
		...shape.plans.map((plan) => plan.identifier),
		invalidates,
	])
	const inputName = shape.bodyType ? freeName('body', taken) : '_'
	const call = `try await self.${escapeIdentifier(operation.name)}(${callArguments(
		shape.leading,
		shape.trailing,
		shape.bodyType ? `${shape.bodyLabel}: ${inputName}` : undefined,
	)})`

	return [
		...header(
			operation,
			`\`${escapeIdentifier(operation.name)}\` as a write a \`QueryClient\` sends${shape.bodyType ? ', its body the input' : ''}. Once it succeeds, the reads under \`${invalidates}\` are fetched again: \`${helper.invalidates!.map((path) => path.join('/')).join('`, `')}\` unless told otherwise.`,
		),
		`public func ${escapeIdentifier(helper.name)}(${parameters.join(', ')}) -> ${context.builtin('MutationRequest')}<${input}, ${output}> {`,
		`${INDENT}${context.builtin('MutationRequest')}(invalidates: ${invalidates}) { ${inputName} in ${call} }`,
		'}',
	]
}
