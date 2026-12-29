import type { SwiftContext } from './context.js'
import { openEnumSource } from './generate-types.js'
import { validationRules } from './generate-validation.js'
import {
	docComment,
	escapeIdentifier,
	isReservedWord,
	stringLiteral,
} from './naming.js'
import { isPlainText, isScalar, mappedText, scalarText } from './scalars.js'

import {
	progressParameterName,
	timeoutParameterName,
	transfersFile,
} from '@/model/transfer.js'
import {
	isIdempotentOperation,
	type Operation,
	type Parameter,
	type Schema,
	type Tag,
} from '@/model/types.js'
import type { GeneratedFile, Logger } from '@/plugin/types.js'

const INDENT = '    '

export type ClientGeneration = {
	/** Whether the `Validatable` conformances exist, so a body can be checked before it is sent. */
	validation: boolean
	logger: Logger
}

/**
 * The facade (`<directory>/Client/<Module>.swift`) and one struct per tag
 * (`<directory>/Client/<Tag>Api.swift`) whose methods are the tag's
 * operations.
 */
export function generateClient(
	context: SwiftContext,
	directory: string,
	options: ClientGeneration,
): GeneratedFile[] {
	// `CustomerApi.Order` then looks inside the struct, never in the module, and an app with two clients has no way
	// left to say whose `Order` it means.
	if (context.facade === context.module) {
		options.logger.warn(
			`molda/swift-client: the client ${context.facade} has its module's name, so a file importing two generated modules cannot qualify a type both declare (${context.module}.<Type>); give it another \`facade\`, such as "${context.module.replace(/Api$/, '')}Client"`,
		)
	}

	const files: GeneratedFile[] = [
		{
			content: facadeSource(context),
			path: `${directory}/Client/${context.facade}.swift`,
		},
	]

	for (const tag of context.document.tags) {
		const operations = context.document.operations.filter(
			(operation) => operation.tag === tag.name,
		)

		files.push({
			content: tagSource(context, tag, operations, options),
			path: `${directory}/Client/${context.tagTypeName(tag)}.swift`,
		})
	}

	// Top level, as on Kotlin: `CreateOrderErrorCode`, never `OrderApi.CreateOrderErrorCode`.
	for (const operation of context.document.operations) {
		if (operation.errorCodes.length > 0) {
			files.push({
				content: [
					'import Foundation',
					'import MoldaRuntime',
					'',
					...errorCodeSource(context, operation),
					'',
				].join('\n'),
				path: `${directory}/Client/${context.errorCodeTypeName(operation)}.swift`,
			})
		}
	}

	return files
}

function facadeSource(context: SwiftContext): string {
	const { document } = context
	const lines = [
		'import Foundation',
		'import MoldaRuntime',
		'',
		...docComment(
			`The client of ${document.title} ${document.version}: one property per tag, each holding the tag's operations.\n\n    let api = ${context.facade}(configuration: .init(baseURL: url))\n    let value = try await api.<tag>.<operation>()`,
		),
		`public struct ${context.facade}: ${context.builtin('Sendable')} {`,
		`${INDENT}/// The servers the document lists, in its order; variables stay as \`{name}\`.`,
		`${INDENT}public static let servers: [${context.builtin('String')}] = [${document.servers.map(stringLiteral).join(', ')}]`,
		'',
	]

	for (const tag of document.tags) {
		lines.push(
			...docComment(
				tag.description ?? `The operations tagged \`${tag.name}\`.`,
				INDENT,
			),
			`${INDENT}public let ${escapeIdentifier(tag.identifier)}: ${context.tagTypeName(tag)}`,
		)
	}

	lines.push(
		'',
		`${INDENT}public init(configuration: ${context.builtin('ClientConfiguration')}) {`,
		`${INDENT}${INDENT}let client = ${context.builtin('HTTPClient')}(configuration: configuration)`,
	)

	for (const tag of document.tags) {
		lines.push(
			`${INDENT}${INDENT}self.${escapeIdentifier(tag.identifier)} = ${context.tagTypeName(tag)}(client: client)`,
		)
	}

	lines.push(`${INDENT}}`, '}', '')

	return lines.join('\n')
}

function tagSource(
	context: SwiftContext,
	tag: Tag,
	operations: Operation[],
	options: ClientGeneration,
): string {
	const typeName = context.tagTypeName(tag)
	const lines = [
		'import Foundation',
		'import MoldaRuntime',
		'',
		...docComment(tag.description ?? `The operations tagged \`${tag.name}\`.`),
		`public struct ${typeName}: ${context.builtin('Sendable')} {`,
		`${INDENT}public let client: ${context.builtin('HTTPClient')}`,
		'',
		`${INDENT}public init(client: ${context.builtin('HTTPClient')}) {`,
		`${INDENT}${INDENT}self.client = client`,
		`${INDENT}}`,
	]

	for (const operation of operations) {
		lines.push('', ...operationSource(context, operation, options).map(indent))
	}

	lines.push('}', '')

	return lines.join('\n')
}

function indent(line: string): string {
	return line === '' ? '' : `${INDENT}${line}`
}

// MARK: Operations

export type ParameterPlan = {
	parameter: Parameter
	/** The name the method body uses: the parameter's name, or `<name>Value` for a Swift keyword. */
	identifier: string
	/** How the signature declares it: `name`, or `` `protocol` protocolValue `` with the keyword as the label. */
	declared: string
	/** `String`, `Int64?`, `Field<String>`. */
	type: string
	/** ` = nil`, ` = .absent`, or nothing. */
	fallback: string
	/** How the value is held: always there, optional (`nil` leaves it out), or a `Field`. */
	holding: 'value' | 'optional' | 'field'
}

function planParameter(
	context: SwiftContext,
	parameter: Parameter,
): ParameterPlan {
	const base = context.baseType(parameter.schema, 'full')
	const nullable = context.resolve(parameter.schema).nullable
	// A keyword is the argument label only, so the body never reads `self`
	// or `` `default` `` as a value.
	const reserved = isReservedWord(parameter.name)
	const identifier = reserved ? `${parameter.name}Value` : parameter.name
	const declared = reserved ? `${parameter.name} ${identifier}` : identifier

	if (parameter.location === 'path' || (parameter.required && !nullable)) {
		return {
			declared,
			fallback: '',
			holding: 'value',
			identifier,
			parameter,
			type: base,
		}
	}

	if (parameter.location === 'query' && nullable && !parameter.required) {
		return {
			declared,
			fallback: ' = .absent',
			holding: 'field',
			identifier,
			parameter,
			type: `${context.builtin('Field')}<${base}>`,
		}
	}

	return {
		declared,
		fallback: parameter.required ? '' : ' = nil',
		holding: 'optional',
		identifier,
		parameter,
		type: `${base}?`,
	}
}

/** A local name no parameter takes: `request`, else `httpRequest`. */
function localName(base: string, taken: Set<string>): string {
	let name = base
	let index = 1

	while (taken.has(name)) {
		name =
			index === 1
				? `http${base.charAt(0).toUpperCase()}${base.slice(1)}`
				: `${base}${index}`
		index += 1
	}

	taken.add(name)

	return name
}

/** An operation's parameters as its method declares them, in signature order. */
export type OperationShape = {
	plans: ParameterPlan[]
	/** Path, then required, parameters: before the body. */
	leading: ParameterPlan[]
	/** Optional parameters: after the body. */
	trailing: ParameterPlan[]
	/** The body's argument label: `body`, or `requestBody` when a parameter is named `body`. */
	bodyLabel: string
	/** `Pet`, `Pet?` for an optional body; `undefined` without one. */
	bodyType: string | undefined
	bodyOptional: boolean
	/** Every identifier the method takes, and the local names it made. */
	taken: Set<string>
}

/** How the method of `operation` takes its arguments; the query plugin calls it the same way. */
export function operationShape(
	context: SwiftContext,
	operation: Operation,
): OperationShape {
	const plans = operation.parameters.map((parameter) =>
		planParameter(context, parameter),
	)
	const taken = new Set(plans.map((plan) => plan.identifier))
	const bodyLabel = taken.has('body')
		? localName('requestBody', taken)
		: localName('body', taken)
	const body = operation.body
	const bodyNullable = body ? context.resolve(body.schema).nullable : false
	const bodyOptional = body ? !body.required || bodyNullable : false

	return {
		bodyLabel,
		bodyOptional,
		bodyType: body
			? `${context.baseType(body.schema, 'request')}${bodyOptional ? '?' : ''}`
			: undefined,
		leading: [
			...plans.filter((plan) => plan.parameter.location === 'path'),
			...plans.filter(
				(plan) => plan.parameter.location !== 'path' && plan.fallback === '',
			),
		],
		plans,
		taken,
		trailing: plans.filter(
			(plan) => plan.parameter.location !== 'path' && plan.fallback !== '',
		),
	}
}

function operationSource(
	context: SwiftContext,
	operation: Operation,
	options: ClientGeneration,
): string[] {
	const shape = operationShape(context, operation)
	const { bodyLabel, bodyOptional, bodyType, plans, taken } = shape
	const requestName = localName('request', taken)
	const body = operation.body
	const signature = shape.leading.map(
		(plan) => `${plan.declared}: ${plan.type}`,
	)

	if (bodyType) {
		signature.push(`${bodyLabel}: ${bodyType}${bodyOptional ? ' = nil' : ''}`)
	}

	signature.push(
		...shape.trailing.map(
			(plan) => `${plan.declared}: ${plan.type}${plan.fallback}`,
		),
	)

	// A file going up or coming down: the transport tells `progress` how far it is, and `timeout`
	// replaces the configuration's for this call. The model's names, never renamed here: Kotlin
	// takes the same ones, in the same order (the handler last, for a trailing closure).
	const moves = transfersFile(context.document, operation)
	const progress = moves ? progressParameterName(operation) : undefined
	const timeout = moves ? timeoutParameterName(operation) : undefined

	if (timeout && progress) {
		taken.add(timeout)
		taken.add(progress)
		signature.push(
			`${timeout}: ${context.builtin('Duration')}? = nil`,
			`${progress}: ${context.builtin('TransferProgressHandler')}? = nil`,
		)
	}

	const result = resultOf(context, operation)
	const name = escapeIdentifier(operation.name)
	const header = [
		...operationDoc(context, operation, progress, timeout),
		...(operation.deprecated
			? [
					'@available(*, deprecated)',
				]
			: []),
	]
	const returns = result.type === undefined ? '' : ` -> ${result.type}`
	const declaration = `public func ${name}(${signature.join(', ')}) async throws(${context.builtin('MoldaError')})${returns}`
	const unsupported = body ? unsupportedBody(context, operation) : undefined

	if (unsupported) {
		options.logger.warn(
			`molda/swift-client: ${operation.id} — ${unsupported}; the method is generated as unavailable`,
		)

		return [
			...header,
			`@available(*, unavailable, message: ${stringLiteral(unsupported)})`,
			`${declaration} {`,
			`${INDENT}fatalError(${stringLiteral(unsupported)})`,
			'}',
		]
	}

	const statements: string[] = []
	const method = operation.method
	// GET, PUT and DELETE by their method; any other with an `Idempotency-Key` header, whose key every
	// retry of the call sends again.
	const idempotent = isIdempotentOperation(operation)

	// `pathTemplate`: the path as the document writes it, for a log that never shows a path parameter's value.
	statements.push(
		`var ${requestName} = ${context.builtin('HTTPRequest')}(method: .${method}, path: ${pathLiteral(context, operation, plans)}${operation.path.includes('{') ? `, pathTemplate: ${stringLiteral(operation.path)}` : ''}${idempotent ? ', isIdempotent: true' : ''}${timeout ? `, timeout: ${timeout}` : ''}${progress ? `, progress: ${progress}` : ''})`,
	)

	for (const plan of plans) {
		if (plan.parameter.location === 'query') {
			statements.push(...queryStatements(context, requestName, plan, options))
		} else if (
			plan.parameter.location === 'header' &&
			operation.idempotencyKey?.generated === true &&
			operation.idempotencyKey.parameter === plan.parameter.name
		) {
			// The caller's key, else a new one made once for this call: a retry sends the same.
			statements.push(
				`${requestName}.headers[${stringLiteral(plan.parameter.wireName)}] = ${plan.identifier} ?? ${context.builtin('HTTPRequest')}.newIdempotencyKey()`,
			)
		} else if (plan.parameter.location === 'header') {
			statements.push(...headerStatements(context, requestName, plan))
		}
	}

	if (body) {
		statements.push(
			...bodyStatements(context, operation, {
				label: bodyLabel,
				optional: bodyOptional,
				requestName,
				taken,
				validation: options.validation,
			}),
		)
	}

	statements.push(
		...sendStatements(context, operation, requestName, result, taken),
	)

	// `var` only when something changes the request after it is made.
	if (
		statements.length > 0 &&
		!statements
			.slice(1)
			.some(
				(line) =>
					line.includes(`&${requestName}`) || line.includes(`${requestName}.`),
			)
	) {
		statements[0] = statements[0]!.replace(/^var /, 'let ')
	}

	return [
		...header,
		`${declaration} {`,
		...statements.map((line) => (line === '' ? '' : `${INDENT}${line}`)),
		'}',
	]
}

function operationDoc(
	context: SwiftContext,
	operation: Operation,
	progress: string | undefined,
	timeout: string | undefined,
): string[] {
	const parts = [
		operation.summary,
		operation.description,
	].filter((part): part is string => Boolean(part?.trim()))
	const parameterLines = operation.parameters
		.map((parameter) =>
			parameter.schema.description
				? `- Parameter ${parameter.name}: ${parameter.schema.description.replaceAll(/\s+/g, ' ').trim()}`
				: undefined,
		)
		.filter((line): line is string => line !== undefined)

	if (timeout) {
		parameterLines.push(
			`- Parameter ${timeout}: How long each attempt of this call may take, the whole transfer included; \`nil\` keeps the configuration's \`timeout\`.`,
		)
	}

	if (progress) {
		parameterLines.push(
			`- Parameter ${progress}: Told how far the file has gone up and the answer has come down; it may run on any thread.`,
		)
	}

	if (operation.errorCodes.length > 0) {
		parts.push(
			`Declares the error codes ${operation.errorCodes.map((code) => `\`${code}\``).join(', ')}: match one with \`catch let MoldaError.api(error) where error.code == "${operation.errorCodes[0]}"\`, or read it as \`${operationErrorCodeHint(context, operation)}\`.`,
		)
	}

	if (operation.idempotencyKey?.generated) {
		parts.push(
			`Safe to send again: \`${operation.idempotencyKey.parameter}\` is sent as \`Idempotency-Key\`, and \`nil\` sends a key made once for this call, which a retry repeats. A caller that sends the same write later (an outbox) passes its own key each time.`,
		)
	}

	if (parameterLines.length > 0) {
		parts.push(parameterLines.join('\n'))
	}

	return docComment(parts.join('\n\n'))
}

function operationErrorCodeHint(
	context: SwiftContext,
	operation: Operation,
): string {
	return `${context.errorCodeTypeName(operation)}(error)`
}

/** `"/pets/\(HTTPRequest.escapePathParameter(petId))"`. */
function pathLiteral(
	context: SwiftContext,
	operation: Operation,
	plans: ParameterPlan[],
): string {
	const request = context.builtin('HTTPRequest')
	let literal = ''
	let rest = operation.path

	for (;;) {
		const match = /\{([^}]+)\}/.exec(rest)

		if (!match) {
			literal += stringLiteral(rest).slice(1, -1)
			break
		}

		literal += stringLiteral(rest.slice(0, match.index)).slice(1, -1)

		const plan = plans.find(
			(candidate) =>
				candidate.parameter.location === 'path' &&
				candidate.parameter.wireName === match[1],
		)

		if (plan) {
			literal += `\\(${request}.escapePathParameter(${textOf(context, plan.identifier, plan.parameter.schema)}))`
		} else {
			literal += stringLiteral(match[0]).slice(1, -1)
		}

		rest = rest.slice(match.index + match[0].length)
	}

	return `"${literal}"`
}

/** Whether a value of `schema` is raw bytes (`Data`): a `binary` or `byte` string. */
function isDataSchema(context: SwiftContext, schema: Schema): boolean {
	const target = context.resolve(schema).target

	return (
		target.kind === 'string' &&
		(target.format === 'binary' || target.format === 'byte')
	)
}

/** Whether `schema` is a list of non-null scalars, written as one query item per element. */
function isScalarList(context: SwiftContext, schema: Schema): boolean {
	const target = context.resolve(schema).target

	return (
		target.kind === 'array' &&
		isScalar(context, target.items) &&
		!context.resolve(target.items).nullable
	)
}

/** The text of a non-optional value for a path or a header: scalars as the query writes them, lists joined by commas, anything else as its JSON. */
function textOf(
	context: SwiftContext,
	expression: string,
	schema: Schema,
): string {
	const target = context.resolve(schema).target

	if (target.kind === 'array' && isScalarList(context, schema)) {
		const element = isPlainText(context, target.items)
			? expression
			: `${expression}.map { ${scalarText(context, '$0', target.items)} }`

		return `${element}.joined(separator: ",")`
	}

	if (isScalar(context, schema)) {
		return scalarText(context, expression, schema)
	}

	return jsonText(context, expression, schema)
}

/** A value the contract has no text form for, written as its JSON, date-times, decimals and UUIDs in their wire formats. */
function jsonText(
	context: SwiftContext,
	expression: string,
	schema: Schema,
): string {
	const wire = context.coding(schema, 'full').toWire(expression)

	return `${context.builtin('String')}(decoding: (try? ${context.builtin('MoldaJSON')}.encoder().encode(${wire})) ?? ${context.builtin('Data')}(), as: UTF8.self)`
}

function queryStatements(
	context: SwiftContext,
	requestName: string,
	plan: ParameterPlan,
	options: ClientGeneration,
): string[] {
	const { parameter, identifier } = plan
	const name = stringLiteral(parameter.wireName)
	const target = context.resolve(parameter.schema).target
	const append = (value: string) =>
		`${requestName}.appendQuery(${name}, ${value})`
	// A required parameter that is `nil` is sent as `null`, as a `Field` would.
	const nullWhenNil = plan.holding === 'optional' && parameter.required
	const holding = nullWhenNil ? 'field' : plan.holding
	const value = nullWhenNil
		? `${context.builtin('Field')}(${identifier})`
		: identifier

	if (target.kind === 'array' && isScalarList(context, parameter.schema)) {
		const items = target.items
		const plain = isPlainText(context, items)
		const each = (expression: string, optionalChain: boolean) =>
			plain
				? expression
				: `${expression}${optionalChain ? '?' : ''}.map { ${scalarText(context, '$0', items)} }`

		switch (holding) {
			case 'value':
				return [
					append(each(value, false)),
				]
			case 'optional':
				return [
					append(each(value, true)),
				]
			case 'field':
				return [
					`switch ${value} {`,
					'case .absent: break',
					`case .null: ${append(`${context.builtin('Field')}<${context.builtin('String')}>.null`)}`,
					`case .value(let values): ${append(each('values', false))}`,
					'}',
				]
		}
	}

	if (!isScalar(context, parameter.schema)) {
		options.logger.warn(
			`molda/swift-client: the query parameter ${parameter.wireName} is not a scalar or a list of non-null scalars; it is written as its JSON`,
		)

		return holding === 'value'
			? [
					append(jsonText(context, value, parameter.schema)),
				]
			: [
					append(
						`${value}.map { ${jsonText(context, '$0', parameter.schema)} }`,
					),
				]
	}

	return holding === 'value'
		? [
				append(scalarText(context, value, parameter.schema)),
			]
		: [
				append(mappedText(context, value, parameter.schema)),
			]
}

function headerStatements(
	context: SwiftContext,
	requestName: string,
	plan: ParameterPlan,
): string[] {
	const { parameter, identifier, holding } = plan
	const name = stringLiteral(parameter.wireName)

	if (holding === 'value') {
		return [
			`${requestName}.headers[${name}] = ${textOf(context, identifier, parameter.schema)}`,
		]
	}

	const text = textOf(context, '$0', parameter.schema)

	return [
		`${requestName}.headers[${name}] = ${text === '$0' ? identifier : `${identifier}.map { ${text} }`}`,
	]
}

// MARK: Bodies

/** Why a body cannot be sent yet, or `undefined` when it can. */
export function unsupportedBody(
	context: SwiftContext,
	operation: Operation,
): string | undefined {
	const body = operation.body!
	const target = context.resolve(body.schema).target

	if (
		(body.contentType === 'multipart' || body.contentType === 'form') &&
		target.kind !== 'object'
	) {
		return `Molda sends a ${body.mediaType} body only when its schema is an object; the schema of ${operation.id} is of kind ${target.kind}`
	}

	if (body.contentType === 'binary' && target.kind !== 'string') {
		return `Molda sends a ${body.mediaType} body only as Data or String; the schema of ${operation.id} is of kind ${target.kind}`
	}

	return undefined
}

type BodyGeneration = {
	label: string
	optional: boolean
	requestName: string
	taken: Set<string>
	validation: boolean
}

function bodyStatements(
	context: SwiftContext,
	operation: Operation,
	generation: BodyGeneration,
): string[] {
	const body = operation.body!
	const { label, optional, requestName } = generation
	const value = optional ? 'body' : label
	const statements: string[] = []
	const client = 'self.client'
	const nominal = context.isNominal(body.schema)

	if (generation.validation && body.contentType !== 'binary') {
		if (nominal) {
			if (body.contentType !== 'json') {
				statements.push(
					`if ${client}.configuration.validateRequests {`,
					`${INDENT}let issues = ${context.builtin('Validation')}.issues(of: ${value})`,
					`${INDENT}guard issues.isEmpty else { throw ${context.builtin('MoldaError')}.validation(issues) }`,
					'}',
				)
			}
		} else {
			const rules = validationRules(context, {
				expression: value,
				key: undefined,
				optional: false,
				schema: body.schema,
				side: 'request',
			})

			if (rules.length > 0) {
				statements.push(
					`if ${client}.configuration.validateRequests {`,
					`${INDENT}var context = ${context.builtin('ValidationContext')}()`,
					...rules.map((line) => `${INDENT}${line}`),
					`${INDENT}guard context.isValid else { throw ${context.builtin('MoldaError')}.validation(context.issues) }`,
					'}',
				)
			}
		}
	}

	switch (body.contentType) {
		case 'json': {
			const coding = context.coding(body.schema, 'request')

			statements.push(
				`try ${client}.encode(${coding.toWire(value)}, into: &${requestName})`,
			)
			break
		}
		case 'multipart':
		case 'form':
			statements.push(...formStatements(context, operation, value, generation))
			break
		case 'binary': {
			const target = context.resolve(body.schema).target
			const data =
				target.kind === 'string' &&
				(target.format === 'binary' || target.format === 'byte')
					? value
					: `${context.builtin('Data')}(${value}.utf8)`

			statements.push(
				`${requestName}.body = ${data}`,
				`${requestName}.headers["content-type"] = ${stringLiteral(body.mediaType)}`,
			)
			break
		}
	}

	if (!optional) {
		return statements
	}

	return [
		`if let body = ${label} {`,
		...statements.map((line) => `${INDENT}${line}`),
		'}',
	]
}

/** The parts of a multipart or url-encoded body, one per property of the request shape. */
function formStatements(
	context: SwiftContext,
	operation: Operation,
	value: string,
	generation: BodyGeneration,
): string[] {
	const body = operation.body!
	const resolved = context.resolve(body.schema)
	const multipart = body.contentType === 'multipart'
	const form = localName('form', generation.taken)
	const statements = [
		`var ${form} = ${context.builtin(multipart ? 'MultipartFormData' : 'FormURLEncodedBody')}()`,
	]
	const owner = resolved.owner

	if (!owner) {
		return statements
	}

	const plans = context.planProperties({
		named: owner,
		side: 'request',
		typeName: context.typeName(owner.name, 'request'),
	})

	for (const plan of plans) {
		const name = stringLiteral(plan.wireName)
		const member = `${value}.${plan.storage}${plan.representation === 'field' ? '.value' : ''}`
		const optional = plan.representation !== 'value'
		const target = plan.resolved.target
		const isData =
			target.kind === 'string' &&
			(target.format === 'binary' || target.format === 'byte')

		if (isData && multipart) {
			statements.push(
				`${form}.append(${name}, data: ${member}, fileName: ${name})`,
			)
		} else if (isData) {
			statements.push(
				`${form}.append(${name}, ${member}${optional ? '?' : ''}.base64EncodedString())`,
			)
		} else if (isScalar(context, plan.property.schema)) {
			const text = optional
				? mappedText(context, member, plan.property.schema)
				: scalarText(context, member, plan.property.schema)

			statements.push(`${form}.append(${name}, ${text})`)
		} else if (
			multipart &&
			target.kind === 'array' &&
			isDataSchema(context, target.items) &&
			!context.resolve(target.items).nullable
		) {
			// A list of files: one file part per element, under the same name.
			statements.push(
				`for element in ${member}${optional ? ' ?? []' : ''} {`,
				`${INDENT}${form}.append(${name}, data: element, fileName: ${name})`,
				'}',
			)
		} else if (
			target.kind === 'array' &&
			isScalarList(context, plan.property.schema)
		) {
			const text = isPlainText(context, target.items)
				? member
				: `${member}${optional ? '?' : ''}.map { ${scalarText(context, '$0', target.items)} }`

			statements.push(`${form}.append(${name}, ${text})`)
		} else if (multipart) {
			const wire = plan.coding.formatted
				? optional
					? `${member}.map { ${plan.coding.toWire('$0')} }`
					: plan.coding.toWire(member)
				: member

			statements.push(`try ${form}.appendJSON(${name}, ${wire})`)
		} else {
			// A url-encoded form has no JSON parts: the value is its JSON text.
			const text = optional
				? `${member}.map { ${jsonText(context, '$0', plan.property.schema)} }`
				: jsonText(context, member, plan.property.schema)

			statements.push(`${form}.append(${name}, ${text})`)
		}
	}

	statements.push(`${generation.requestName}.setBody(${form})`)

	return statements
}

// MARK: Results

export type Result = {
	/** The Swift return type; `undefined` for `Void`. */
	type: string | undefined
	schema: Schema | undefined
	contentType: string | undefined
	nullable: boolean
}

export function resultOf(context: SwiftContext, operation: Operation): Result {
	const success = operation.success
	const schema = success?.schema

	if (!schema) {
		return {
			contentType: undefined,
			nullable: false,
			schema: undefined,
			type: undefined,
		}
	}

	const nullable = context.resolve(schema).nullable && schema.kind !== 'unknown'

	return {
		contentType: success.contentType,
		nullable,
		schema,
		type: `${context.baseType(schema, 'full')}${nullable ? '?' : ''}`,
	}
}

function sendStatements(
	context: SwiftContext,
	operation: Operation,
	requestName: string,
	result: Result,
	taken: Set<string>,
): string[] {
	const success = `[${operation.successStatuses.join(', ')}]`
	const client = 'self.client'

	if (!result.schema || result.type === undefined) {
		return [
			`try await ${client}.send(${requestName}, success: ${success})`,
		]
	}

	const contentType = result.contentType ?? 'application/json'
	const json = contentType.includes('json')
	const target = context.resolve(result.schema).target
	const isText = target.kind === 'string' && target.format === undefined

	if (!json && isText) {
		const response = localName('response', taken)

		return [
			`let ${response} = try await ${client}.response(for: ${requestName}, success: ${success})`,
			`return ${context.builtin('String')}(decoding: ${response}.body, as: UTF8.self)`,
		]
	}

	const isData =
		target.kind === 'string' &&
		(target.format === 'binary' || target.format === 'byte')

	if (!json && isData && result.nullable) {
		// The runtime hands raw bytes back only for `Data` itself, so `Data?` reads them here.
		const response = localName('response', taken)

		return [
			`let ${response} = try await ${client}.response(for: ${requestName}, success: ${success})`,
			`return ${response}.isEmpty ? nil : ${response}.body`,
		]
	}

	if (!json && isData) {
		// A file: the body as it came, never JSON base64.
		return [
			`return try await ${client}.send(${requestName}, expecting: ${context.builtin('Data')}.self, success: ${success})`,
		]
	}

	const coding = context.coding(result.schema, 'full')

	if (!coding.formatted) {
		return [
			`return try await ${client}.send(${requestName}, expecting: ${result.type}.self, success: ${success})`,
		]
	}

	const wire = localName('wire', taken)
	const wireType = `${coding.wireType}${result.nullable ? '?' : ''}`
	const value = result.nullable
		? `${wire}.map { ${coding.toValue('$0')} }`
		: coding.toValue(wire)

	return [
		`let ${wire} = try await ${client}.send(${requestName}, expecting: ${wireType}.self, success: ${success})`,
		`return ${value}`,
	]
}

// MARK: Error codes

function errorCodeSource(
	context: SwiftContext,
	operation: Operation,
): string[] {
	const typeName = context.errorCodeTypeName(operation)
	const cases = operation.errorCodeType!.cases
	const moldaError = context.builtin('MoldaError')
	const lines = [
		`/// The catalogue codes \`${operation.name}\` declares. Match a thrown error by its code:`,
		'///',
		`///     catch let ${moldaError}.api(error) where error.code == ${stringLiteral(operation.errorCodes[0]!)} { … }`,
		`///     if ${operationErrorCodeHint(context, operation).replace('(error)', '')}(error) == .${escapeIdentifier(cases[0]!.name)} { … }`,
	]

	return [
		...lines,
		...openEnumSource(
			context,
			typeName,
			{
				cases,
				kind: 'enum',
				values: operation.errorCodes,
				valueType: 'string',
			},
			undefined,
			operation.errorCodeType!.labelNamespace,
			'',
			[
				'/// The code of `error`, when it is an API error that carries one.',
				`public init?(_ error: ${moldaError}) {`,
				`${INDENT}guard let code = error.apiError?.code else { return nil }`,
				`${INDENT}self.init(rawValue: code)`,
				'}',
			],
		),
	]
}
