import { KotlinGeneration } from './kotlin-generation.js'
import { type PropertyPlan, planProperties } from './kotlin-properties.js'
import { enumCaseNames, errorCodeName, tagApiName } from './kotlin-schemas.js'
import {
	escapeIdentifier,
	indentLines,
	kdoc,
	stringLiteral,
} from './kotlin-syntax.js'
import { type KotlinTypes, RUNTIME } from './kotlin-types.js'
import type { KotlinPluginOptions } from './options.js'
import { deprecatedAnnotation, renderOpenEnum } from './plugin-types.js'
import { ValidationRules } from './validation-rules.js'

import {
	progressParameterName,
	timeoutParameterName,
	transfersFile,
} from '@/model/transfer.js'
import type {
	MoldaDocument,
	Operation,
	Parameter,
	RequestBody,
	Schema,
	Tag,
} from '@/model/types.js'
import { isIdempotentOperation } from '@/model/types.js'
import {
	definePlugin,
	type GeneratedFile,
	type Logger,
	type Plugin,
} from '@/plugin/types.js'

const INDENT = '    '

const METHODS: Record<Operation['method'], string> = {
	delete: 'Delete',
	get: 'Get',
	patch: 'Patch',
	post: 'Post',
	put: 'Put',
}

/** `application/json`, `application/problem+json`, `application/json; charset=utf-8`. */
function isJsonMediaType(mediaType: string): boolean {
	const essence = mediaType.split(';')[0]!.trim().toLowerCase()

	return essence === 'application/json' || essence.endsWith('+json')
}

/** One parameter of the generated function. */
export type FunctionParameter = {
	identifier: string
	declaration: string
	documentation?: string
}

/** How an operation's request body is written, or why it cannot be. */
type BodyPlan =
	| {
			supported: true
			parameter: FunctionParameter
			expression: string
			/** True when it is checked against its schema before it leaves (`validateRequests`). */
			validated: boolean
	  }
	| {
			supported: false
			parameter: FunctionParameter
			reason: string
	  }

/** How the function of an operation declares `parameter`; the query plugin declares its helpers' the same way. */
export function functionParameter(
	types: KotlinTypes,
	parameter: Parameter,
): FunctionParameter {
	const type = types.typeOf(parameter.schema, 'request')
	const identifier = escapeIdentifier(parameter.name)
	const field = types.runtime('Field')
	let declaration: string

	if (parameter.required) {
		declaration = `${identifier}: ${type.text}${type.nullable ? '?' : ''}`
	} else if (type.nullable) {
		declaration = `${identifier}: ${field}<${type.text}> = ${field}.Absent`
	} else {
		declaration = `${identifier}: ${type.text}? = null`
	}

	return {
		declaration,
		identifier,
		...(parameter.schema.description !== undefined
			? {
					documentation: parameter.schema.description,
				}
			: {}),
	}
}

/** The parameters of an operation's function in signature order: path, required, then optional ones (the body sits before the optional ones). */
export function orderedParameters(operation: Operation): {
	leading: Parameter[]
	trailing: Parameter[]
} {
	const parameters = operation.parameters

	return {
		leading: [
			...parameters.filter((parameter) => parameter.location === 'path'),
			...parameters.filter(
				(parameter) => parameter.location !== 'path' && parameter.required,
			),
		],
		trailing: parameters.filter(
			(parameter) => parameter.location !== 'path' && !parameter.required,
		),
	}
}

/** The name of an operation's body argument: `body`, or `requestBody` when a parameter is named `body`. */
export function bodyIdentifier(operation: Operation): string {
	return operation.parameters.some((parameter) => parameter.name === 'body')
		? 'requestBody'
		: 'body'
}

/** The type an operation's body argument has: `Pet`, `Pet?`, `ByteArray`. */
export function bodyType(types: KotlinTypes, body: RequestBody): string {
	const type = types.typeOf(body.schema, 'request')
	const nullable = !body.required || type.nullable
	const declared =
		body.contentType === 'binary' ? types.use('kotlin.ByteArray') : type.text

	return `${declared}${nullable ? '?' : ''}`
}

/** Why an operation's body cannot be sent (its function is an error stub), or `undefined`. */
export function unsupportedBodyReason(
	types: KotlinTypes,
	body: RequestBody,
): string | undefined {
	if (body.contentType !== 'form' && body.contentType !== 'multipart') {
		return undefined
	}

	const declared = types.typeOf(body.schema, 'request').resolved.declared

	return declared?.schema.kind === 'object'
		? undefined
		: `its ${body.mediaType} body is not an object`
}

/** What an operation's function returns: the success body's type, `String` for text, `ByteArray` for other media, else `Unit`. */
export function resultType(types: KotlinTypes, operation: Operation): string {
	const success = operation.success

	if (!success?.schema) {
		return types.use('kotlin.Unit')
	}

	const type = types.typeOf(success.schema, 'response')

	if (
		success.contentType === undefined ||
		isJsonMediaType(success.contentType)
	) {
		return `${type.text}${type.nullable ? '?' : ''}`
	}

	const isText =
		type.resolved.declared === undefined &&
		type.resolved.schema.kind === 'string' &&
		type.resolved.schema.format === undefined &&
		success.contentType.toLowerCase().startsWith('text/')

	return types.use(isText ? 'kotlin.String' : 'kotlin.ByteArray')
}

/**
 * The serializer of [resultType], for a `QueryClient` that persists the
 * answer: the JSON one, `Base64ByteArraySerializer` for bytes,
 * `String.serializer()` for text; `undefined` for an operation that answers
 * nothing, which has nothing to keep.
 */
export function resultSerializer(
	types: KotlinTypes,
	operation: Operation,
): string | undefined {
	const success = operation.success

	if (!success?.schema) {
		return undefined
	}

	if (
		success.contentType === undefined ||
		isJsonMediaType(success.contentType)
	) {
		return types.serializerOf(success.schema, 'response')
	}

	const type = types.typeOf(success.schema, 'response')
	const isText =
		type.resolved.declared === undefined &&
		type.resolved.schema.kind === 'string' &&
		type.resolved.schema.format === undefined &&
		success.contentType.toLowerCase().startsWith('text/')

	return isText
		? `${types.use('kotlin.String')}.${types.file.useFunction('kotlinx.serialization.builtins.serializer')}()`
		: types.runtime('Base64ByteArraySerializer')
}

class OperationWriter {
	private readonly rules: ValidationRules
	private readonly client: string
	private readonly identifiers: Set<string>
	private readonly bodyIdentifier: string

	constructor(
		private readonly types: KotlinTypes,
		private readonly document: MoldaDocument,
		private readonly operation: Operation,
		apiName: string,
		private readonly validation: boolean,
		private readonly logger: Logger,
	) {
		this.rules = new ValidationRules(types)
		this.identifiers = new Set(
			operation.parameters.map((parameter) => parameter.name),
		)
		this.client = this.identifiers.has('httpClient')
			? `this@${apiName}.httpClient`
			: 'httpClient'

		if (operation.body && this.identifiers.has('body')) {
			this.bodyIdentifier = 'requestBody'
			logger.warn(
				`molda/kotlin-client: ${operation.id} has a parameter named body, so its request body is requestBody`,
			)
		} else {
			this.bodyIdentifier = 'body'
		}
	}

	private runtime(name: string): string {
		return this.types.runtime(name)
	}

	private parameter(parameter: Parameter): FunctionParameter {
		return functionParameter(this.types, parameter)
	}

	private isField(parameter: Parameter): boolean {
		return (
			!parameter.required &&
			this.types.typeOf(parameter.schema, 'request').nullable
		)
	}

	private isNullable(parameter: Parameter): boolean {
		const nullable = this.types.typeOf(parameter.schema, 'request').nullable

		return parameter.required ? nullable : !nullable
	}

	private bodyPlan(body: RequestBody): BodyPlan {
		const identifier = this.bodyIdentifier
		const optional = !body.required
		const type = this.types.typeOf(body.schema, 'request')
		const nullable = optional || type.nullable
		const declaredType =
			body.contentType === 'binary'
				? this.types.use('kotlin.ByteArray')
				: type.text
		const suffix = optional ? '? = null' : nullable ? '?' : ''
		const parameter: FunctionParameter = {
			declaration: `${identifier}: ${declaredType}${suffix}`,
			documentation:
				body.schema.description ?? `The \`${body.mediaType}\` body.`,
			identifier,
		}
		const httpBody = this.runtime('HttpBody')
		const value = nullable ? 'it' : identifier
		const wrap = (expression: string): string =>
			nullable ? `${identifier}?.let { ${expression} }` : expression

		switch (body.contentType) {
			case 'json': {
				const serializer = this.types.plainSerializerOf(type, 'request')
				const json = `${this.client}.configuration.json`
				const declared = type.resolved.declared
				const isValidatable =
					declared !== undefined &&
					(declared.schema.kind === 'object' ||
						declared.schema.kind === 'union')
				let checked = value

				if (this.validation && isValidatable) {
					checked = `${this.client}.validate(${value})`
				} else if (this.validation) {
					// A body that is not a class (a list): its rules run on the value itself.
					const lines = this.rules.rules(
						body.schema,
						'checked',
						'null',
						false,
						'request',
					)

					if (lines.length > 0) {
						const check = `if (${this.client}.configuration.validateRequests) ${this.runtime('Validation')}.parse(object : ${this.runtime('Validatable')} {\n${INDENT}override fun validate(context: ${this.runtime('ValidationContext')}) {\n${indentLines(lines.join('\n'), `${INDENT}${INDENT}`)}\n${INDENT}}\n})`

						checked = `${value}.also { checked ->\n${indentLines(check, INDENT)}\n}`
					}
				}

				return {
					expression: wrap(
						`${httpBody}.json(${serializer}, ${checked}, ${json})`,
					),
					parameter,
					supported: true,
					validated: checked !== value,
				}
			}
			case 'binary':
				return {
					expression: wrap(
						`${httpBody}.Bytes(${value}, ${stringLiteral(body.mediaType)})`,
					),
					parameter,
					supported: true,
					validated: false,
				}
			case 'form':
			case 'multipart': {
				const declared = type.resolved.declared
				const reason = unsupportedBodyReason(this.types, body)

				if (reason !== undefined || declared?.schema.kind !== 'object') {
					return {
						parameter,
						reason: reason ?? `its ${body.mediaType} body is not an object`,
						supported: false,
					}
				}

				const plans = planProperties(
					declared.schema.properties,
					declared.name,
					'request',
					this.types,
				)
				const multipart = body.contentType === 'multipart'
				// The fields are read from the checked value, once.
				const validated = this.validation
				const source = validated ? 'checked' : value
				const parts = plans.map((plan) =>
					this.formPart(plan, source, multipart),
				)
				const builder = this.runtime(
					multipart ? 'MultipartFormData' : 'FormUrlEncodedBody',
				)
				const built = `${builder}().apply {\n${indentLines(parts.join('\n'), INDENT)}\n}.body()`
				const expression = validated
					? `${this.client}.validate(${value}).let { checked ->\n${indentLines(built, INDENT)}\n}`
					: built

				return {
					expression: wrap(expression),
					parameter,
					supported: true,
					validated,
				}
			}
		}
	}

	/** Whether a value of `schema` is one piece of text in a form: a string, a number, a boolean, an enum, a union of those. */
	private isScalar(schema: Schema): boolean {
		const resolved = this.types.index.resolve(schema)
		const target = resolved.schema

		switch (target.kind) {
			case 'string':
			case 'integer':
			case 'number':
			case 'boolean':
			case 'enum':
				return true
			case 'union':
				return (
					resolved.declared !== undefined &&
					target.variants.every((variant) => this.isScalar(variant.schema))
				)
			default:
				return false
		}
	}

	/**
	 * One property as form parts, the rules Swift's `formStatements` follows:
	 * bytes are a file part (multipart) or base64 text (url-encoded), a scalar
	 * is its text, a list of files or scalars one part per element, anything
	 * else its JSON (a JSON part in multipart). An absent or `null` value adds
	 * nothing.
	 */
	private formPart(
		plan: PropertyPlan,
		source: string,
		multipart: boolean,
	): string {
		const name = stringLiteral(plan.property.wireName)
		const read = `${source}.${plan.identifier}`
		const optional = plan.form === 'field' || plan.nullable
		const value =
			plan.form === 'field'
				? `${read}.${this.types.file.useFunction(`${RUNTIME}.valueOrNull`)}()`
				: read
		const call = optional ? '?.' : '.'
		const target = this.types.index.resolve(plan.property.schema).schema
		// `byte` and `binary` are both `ByteArray`, as both are Swift's `Data`.
		const isBytes = (schema: Schema): boolean => {
			const resolved = this.types.index.resolve(schema)

			return (
				resolved.schema.kind === 'string' &&
				(resolved.schema.format === 'binary' ||
					resolved.schema.format === 'byte') &&
				!resolved.nullable
			)
		}
		const json = `${this.client}.configuration.json`

		// Url-encoded, bytes are text like any scalar: `UrlEncoding.text` writes them in base64.
		if (
			multipart &&
			target.kind === 'string' &&
			(target.format === 'binary' || target.format === 'byte')
		) {
			return `appendFile(${name}, ${value}, fileName = ${name})`
		}

		if (this.isScalar(plan.property.schema)) {
			return `append(${name}, ${value})`
		}

		if (target.kind === 'array' && multipart && isBytes(target.items)) {
			return `${value}${call}forEach { appendFile(${name}, it, fileName = ${name}) }`
		}

		if (
			target.kind === 'array' &&
			this.isScalar(target.items) &&
			!this.types.index.resolve(target.items).nullable
		) {
			return `append(${name}, ${value})`
		}

		const serializer = this.types.plainSerializerOf(
			{
				...plan.type,
				nullable: false,
			},
			'request',
		)

		return multipart
			? `appendJson(${name}, ${value}${call}let { ${json}.encodeToJsonElement(${serializer}, it) })`
			: `append(${name}, ${value}${call}let { ${json}.encodeToString(${serializer}, it) })`
	}

	private path(): string {
		const byWireName = new Map(
			this.operation.parameters
				.filter((parameter) => parameter.location === 'path')
				.map((parameter) => [
					parameter.wireName,
					parameter,
				]),
		)
		const parts = this.operation.path.split(/(\{[^}]+\})/)
		const text = parts
			.map((part) => {
				const match = /^\{([^}]+)\}$/.exec(part)
				const parameter = match ? byWireName.get(match[1]!) : undefined

				if (parameter) {
					return `\${${this.runtime('UrlEncoding')}.pathSegment(${escapeIdentifier(parameter.name)})}`
				}

				return stringLiteral(part).slice(1, -1)
			})
			.join('')

		return `"${text}"`
	}

	private query(): string | undefined {
		const lines = this.operation.parameters
			.filter((parameter) => parameter.location === 'query')
			.map((parameter) => {
				const identifier = escapeIdentifier(parameter.name)
				const name = stringLiteral(parameter.wireName)

				if (this.isField(parameter) || parameter.required) {
					return `add(${name}, ${identifier})`
				}

				return `addIfNotNull(${name}, ${identifier})`
			})

		return lines.length > 0
			? `${this.runtime('buildQuery')} {\n${indentLines(lines.join('\n'), INDENT)}\n}`
			: undefined
	}

	private headers(contentType?: string): string | undefined {
		const text = `${this.runtime('UrlEncoding')}.text`
		const lines = this.operation.parameters
			.filter((parameter) => parameter.location === 'header')
			.map((parameter) => {
				const identifier = escapeIdentifier(parameter.name)
				const name = stringLiteral(parameter.wireName.toLowerCase())

				if (
					this.operation.idempotencyKey?.generated === true &&
					this.operation.idempotencyKey.parameter === parameter.name
				) {
					// The caller's key, else a new one made once for this call: a retry sends the same.
					return `put(${name}, ${identifier} ?: ${this.runtime('HttpRequest')}.newIdempotencyKey())`
				}

				if (this.isField(parameter)) {
					return `${identifier}.${this.types.file.useFunction(`${RUNTIME}.valueOrNull`)}()?.let { put(${name}, ${text}(it)) }`
				}

				if (this.isNullable(parameter)) {
					return `if (${identifier} != null) put(${name}, ${text}(${identifier}))`
				}

				return `put(${name}, ${text}(${identifier}))`
			})

		if (contentType !== undefined) {
			lines.push(`put("content-type", ${stringLiteral(contentType)})`)
		}

		const string = this.types.use('kotlin.String')

		return lines.length > 0
			? `buildMap<${string}, ${string}> {\n${indentLines(lines.join('\n'), INDENT)}\n}`
			: undefined
	}

	/** The function, or its `@Deprecated(level = ERROR)` stub when the body cannot be sent; the reason is logged. */
	render(): string {
		const operation = this.operation
		const parameters = operation.parameters
		const path = parameters.filter((parameter) => parameter.location === 'path')
		const required = parameters.filter(
			(parameter) => parameter.location !== 'path' && parameter.required,
		)
		const optional = parameters.filter(
			(parameter) => parameter.location !== 'path' && !parameter.required,
		)
		const body = operation.body ? this.bodyPlan(operation.body) : undefined
		const ordered: FunctionParameter[] = [
			...path.map((parameter) => this.parameter(parameter)),
			...required.map((parameter) => this.parameter(parameter)),
		]

		// The body sits between the required parameters and the optional ones, `= null` when optional.
		if (body) {
			ordered.push(body.parameter)
		}

		ordered.push(...optional.map((parameter) => this.parameter(parameter)))

		// A file going up or coming down: the transport tells `progress` how far it is, and `timeout`
		// replaces the configuration's for this call. The model's names, in Swift's order: the
		// handler last, so a trailing lambda still reaches it.
		const moves = transfersFile(this.document, operation)
		const progress = moves ? progressParameterName(operation) : undefined
		const timeout = moves ? timeoutParameterName(operation) : undefined

		if (timeout && progress) {
			ordered.push(
				{
					declaration: `${timeout}: ${this.types.use('kotlin.time.Duration')}? = null`,
					documentation:
						"How long each attempt of this call may take, the whole transfer included; null keeps the configuration's `timeout`.",
					identifier: timeout,
				},
				{
					declaration: `${progress}: ${this.runtime('TransferProgressHandler')}? = null`,
					documentation:
						'Told how far the file has gone up and the answer has come down; it may run on any thread.',
					identifier: progress,
				},
			)
		}

		const success = operation.success
		const statuses =
			operation.successStatuses.length > 0
				? `setOf(${operation.successStatuses.join(', ')})`
				: 'emptySet()'
		// The query plugin's helpers read the same type through `resultType`.
		const returnType = resultType(this.types, operation)
		let send: (request: string) => string = (request) =>
			`${this.client}.send(\n${indentLines(request, INDENT)},\n${INDENT}${statuses},\n)`

		if (success?.schema) {
			const type = this.types.typeOf(success.schema, 'response')
			const isText =
				type.resolved.declared === undefined &&
				type.resolved.schema.kind === 'string' &&
				type.resolved.schema.format === undefined &&
				success.contentType?.toLowerCase().startsWith('text/') === true

			if (
				success.contentType === undefined ||
				isJsonMediaType(success.contentType)
			) {
				const serializer = this.types.serializerOf(success.schema, 'response')

				send = (request) =>
					`${this.client}.send(\n${indentLines(request, INDENT)},\n${INDENT}${serializer},\n${INDENT}${statuses},\n)`
			} else if (isText) {
				send = (request) =>
					`${this.client}.sendBytes(\n${indentLines(request, INDENT)},\n${INDENT}${statuses},\n).decodeToString()`
			} else {
				send = (request) =>
					`${this.client}.sendBytes(\n${indentLines(request, INDENT)},\n${INDENT}${statuses},\n)`
			}
		}

		const documentation = this.documentation(ordered, body)
		const signature = `public suspend fun ${escapeIdentifier(operation.name)}(${
			ordered.length > 0
				? `\n${ordered.map((parameter) => `${INDENT}${parameter.declaration},`).join('\n')}\n`
				: ''
		}): ${returnType}`

		if (body && !body.supported) {
			const message = `${operation.id} cannot be called: ${body.reason}. Send it with HttpClient.send and an HttpBody.Bytes you build.`

			this.logger.warn(`molda/kotlin-client: ${message}`)

			return `${documentation}@Deprecated(level = DeprecationLevel.ERROR, message = ${stringLiteral(message)})\n${signature} =\n${INDENT}throw ${this.types.use('kotlin.UnsupportedOperationException')}(${stringLiteral(message)})\n`
		}

		const contentType =
			body?.supported &&
			operation.body?.contentType === 'json' &&
			operation.body.mediaType.toLowerCase() !== 'application/json'
				? operation.body.mediaType
				: undefined
		const fields = [
			`method = ${this.runtime('HttpMethod')}.${METHODS[operation.method]}`,
			`path = ${this.path()}`,
			// The path as the document writes it, for a log that never shows a path parameter's value.
			...(operation.path.includes('{')
				? [
						`pathTemplate = ${stringLiteral(operation.path)}`,
					]
				: []),
		]
		// A POST or PATCH with an `Idempotency-Key` header may be sent twice; GET, PUT and DELETE
		// already are by their method.
		if (
			isIdempotentOperation(operation) &&
			(operation.method === 'post' || operation.method === 'patch')
		) {
			fields.push('isIdempotent = true')
		}

		const query = this.query()
		const headers = this.headers(contentType)

		if (query) {
			fields.push(`query = ${query}`)
		}

		if (headers) {
			fields.push(`headers = ${headers}`)
		}

		if (body?.supported) {
			fields.push(`body = ${body.expression}`)
		}

		if (progress) {
			fields.push(`progress = ${progress}`)
		}

		if (timeout) {
			fields.push(`timeout = ${timeout}`)
		}

		const request = `${this.runtime('HttpRequest')}(\n${indentLines(fields.map((field) => `${field},`).join('\n'), INDENT)}\n)`
		const deprecated = operation.deprecated ? deprecatedAnnotation('') : ''

		return `${documentation}${deprecated}${signature} = ${send(request)}\n`
	}

	private documentation(
		parameters: FunctionParameter[],
		body?: BodyPlan,
	): string {
		const operation = this.operation
		const lines: string[] = []

		if (operation.summary) {
			lines.push(operation.summary)
		}

		if (operation.description && operation.description !== operation.summary) {
			lines.push(operation.description)
		}

		lines.push(`\`${operation.method.toUpperCase()} ${operation.path}\`.`)

		const failure =
			operation.errorCodes.length > 0
				? `An error answer throws [${this.runtime('ApiException')}]; [${errorCodeName(operation)}.of] reads its \`code\` as one of this operation's catalogue codes.`
				: `An error answer throws [${this.runtime('ApiException')}], no answer [${this.runtime('MoldaException')}.Network], an unreadable one [${this.runtime('MoldaException')}.Decoding].`

		lines.push(failure)

		if (operation.idempotencyKey?.generated) {
			lines.push(
				`Safe to send again: \`${operation.idempotencyKey.parameter}\` is sent as \`Idempotency-Key\`, and null sends a key made once for this call, which a retry repeats. A caller that sends the same write later (an outbox) passes its own key each time.`,
			)
		}

		const tags = parameters
			.filter((parameter) => parameter.documentation !== undefined)
			.map(
				(parameter) =>
					`@param ${parameter.identifier.replaceAll('`', '')} ${parameter.documentation!.replaceAll('\n', ' ')}`,
			)

		if (body?.supported && body.validated) {
			tags.push(
				`@throws ${this.runtime('ValidationException')} when \`validateRequests\` is on and the body breaks its schema; nothing is sent.`,
			)
		}

		if (tags.length > 0) {
			lines.push(tags.join('\n'))
		}

		return kdoc(lines, '')
	}
}

function renderTagApi(
	types: KotlinTypes,
	document: MoldaDocument,
	tag: Tag,
	validation: boolean,
	logger: Logger,
): string {
	const apiName = tagApiName(tag)
	const functions = document.operations
		.filter((operation) => operation.tag === tag.name)
		.map((operation) =>
			indentLines(
				new OperationWriter(
					types,
					document,
					operation,
					apiName,
					validation,
					logger,
				).render(),
				INDENT,
			),
		)
	const documentation = kdoc(
		[
			tag.description ?? '',
			`The operations of the \`${tag.name}\` tag, reached as \`api.${tag.identifier}\` on the client facade.`,
		],
		'',
	)

	return `${documentation}public class ${apiName}(private val httpClient: ${types.runtime('HttpClient')}) {\n${functions.join('\n')}}\n`
}

function renderFacade(
	types: KotlinTypes,
	document: MoldaDocument,
	facade: string,
): string {
	const properties = document.tags.map((tag) => {
		const documentation = kdoc(
			[
				tag.description ?? '',
			],
			INDENT,
		)

		return `${documentation}${INDENT}public val ${escapeIdentifier(tag.identifier)}: ${tagApiName(tag)} = ${tagApiName(tag)}(httpClient)`
	})
	const servers = document.servers.map((server) => stringLiteral(server))
	const example = document.tags[0]
		? `val api = ${facade}(ClientConfiguration(baseUrl = ${facade}.servers.first()))\napi.${document.tags[0].identifier}.…`
		: ''
	const documentation = kdoc(
		[
			`${document.title} ${document.version}: one property per tag, each holding the tag's operations.`,
			example !== '' ? `\`\`\`kotlin\n${example}\n\`\`\`` : '',
		],
		'',
	)
	const list = `${types.use('kotlin.collections.List')}<${types.use('kotlin.String')}>`

	return `${documentation}public class ${facade}(configuration: ${types.runtime('ClientConfiguration')}) {\n${INDENT}private val httpClient: ${types.runtime('HttpClient')} = ${types.runtime('HttpClient')}(configuration)\n\n${properties.join('\n\n')}${properties.length > 0 ? '\n\n' : ''}${INDENT}public companion object {\n${INDENT}${INDENT}/** The document's \`servers\`, in order; variables stay as \`{name}\`. */\n${INDENT}${INDENT}public val servers: ${list} = ${servers.length > 0 ? `listOf(${servers.join(', ')})` : 'emptyList()'}\n${INDENT}}\n}\n`
}

function renderErrorCodes(types: KotlinTypes, operation: Operation): string {
	const name = errorCodeName(operation)
	const apiException = types.runtime('ApiException')

	return renderOpenEnum(
		types,
		name,
		{
			cases: operation.errorCodeType!.cases,
			values: operation.errorCodes,
			valueType: 'string',
		},
		[
			`The catalogue codes the document declares for \`${operation.id}\`. An [${apiException}] carries one in \`code\`:`,
			`\`\`\`kotlin\ncatch (exception: ApiException) {\n    when (${name}.of(exception)) {\n        ${name}.${enumCaseNames(operation.errorCodeType!.cases)[0]} -> …\n        else -> …\n    }\n}\n\`\`\``,
		],
		false,
		operation.errorCodeType!.labelNamespace,
		[
			`${INDENT}public companion object {\n${INDENT}${INDENT}/** The \`code\` of [exception] as this operation's catalogue code; null when the body has none. */\n${INDENT}${INDENT}public fun of(exception: ${apiException}): ${name}? = exception.code?.let(Serializer::fromRaw)\n${INDENT}}`,
		],
	)
}

/**
 * `molda/kotlin-client`: the facade (`<Facade>(configuration)`, one
 * property per tag), `<Tag>Api` with one `suspend fun` per operation, and
 * `<Operation>ErrorCode` for every operation that declares catalogue codes.
 * A body the runtime cannot encode (a form whose schema is not an object) is
 * a `@Deprecated(level = ERROR)` stub, reported as a warning.
 */
export function pluginKotlinClient(options: KotlinPluginOptions): Plugin {
	return definePlugin({
		generate(document, context) {
			const generation = new KotlinGeneration(document, options)
			const validation = options.validation === true
			const files: GeneratedFile[] = []
			const write = (
				name: string,
				render: (types: KotlinTypes) => string,
			): void => {
				const file = generation.newFile()

				files.push({
					content: file.render(render(generation.typesFor(file))),
					path: generation.filePath(name),
				})
			}

			for (const tag of document.tags) {
				write(tagApiName(tag), (types) =>
					renderTagApi(types, document, tag, validation, context.logger),
				)
			}

			for (const operation of document.operations) {
				if (operation.errorCodes.length > 0) {
					write(errorCodeName(operation), (types) =>
						renderErrorCodes(types, operation),
					)
				}
			}

			write(generation.facade, (types) =>
				renderFacade(types, document, generation.facade),
			)

			return generation.sorted(files)
		},
		name: 'molda/kotlin-client',
	})
}
