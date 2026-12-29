import type { MoldaDocument, Operation, Schema } from '@/model/types.js'

/** `application/json`, `application/problem+json`, `application/json; charset=utf-8`. */
function isJsonMediaType(mediaType: string): boolean {
	const essence = mediaType.split(';')[0]!.trim().toLowerCase()

	return essence === 'application/json' || essence.endsWith('+json')
}

/** `schema` followed through its references. */
function target(document: MoldaDocument, schema: Schema): Schema {
	let current = schema
	const seen = new Set<string>()

	while (current.kind === 'ref' && !seen.has(current.name)) {
		const name = current.name

		seen.add(name)

		const named = document.schemas.find((entry) => entry.name === name)

		if (!named) {
			break
		}

		current = named.schema
	}

	return current
}

/**
 * Whether an operation moves a file (decided 2026-11-22): its body is
 * multipart or raw bytes, or its answer is raw bytes (a success body that is
 * not JSON and whose schema is a `binary` or `byte` string). Such an
 * operation takes an optional `progress` handler on both platforms, which the
 * transport tells how far the body has gone up and the answer has come down,
 * and an optional `timeout` for that call alone.
 */
export function transfersFile(
	document: MoldaDocument,
	operation: Operation,
): boolean {
	const body = operation.body

	if (body?.contentType === 'multipart' || body?.contentType === 'binary') {
		return true
	}

	const success = operation.success

	if (!success?.schema || success.contentType === undefined) {
		return false
	}

	if (isJsonMediaType(success.contentType)) {
		return false
	}

	const answer = target(document, success.schema)

	return (
		answer.kind === 'string' &&
		(answer.format === 'binary' || answer.format === 'byte')
	)
}

/** `base` when `taken` leaves it free, else `fallback`, `fallback2`, `fallback3`, … */
function freeName(
	taken: ReadonlySet<string>,
	base: string,
	fallback: string,
): string {
	if (!taken.has(base)) {
		return base
	}

	let name = fallback
	let position = 2

	while (taken.has(name)) {
		name = `${fallback}${position}`
		position += 1
	}

	return name
}

/** The names a transfer argument may not take: the operation's parameters and the body's. */
function takenNames(operation: Operation): Set<string> {
	return new Set([
		'body',
		'requestBody',
		...operation.parameters.map((parameter) => parameter.name),
	])
}

/**
 * The progress parameter's name, the same on both platforms: `progress`,
 * else `transferProgress` when an operation parameter takes it, else
 * `transferProgress2`, `transferProgress3`, … until no parameter (nor `body`
 * or `requestBody`, the body's names) takes it.
 */
export function progressParameterName(operation: Operation): string {
	return freeName(takenNames(operation), 'progress', 'transferProgress')
}

/**
 * The timeout parameter's name (decided 2026-11-22), the same on both
 * platforms: `timeout`, else `transferTimeout` when an operation parameter
 * takes it, else `transferTimeout2`, `transferTimeout3`, … until no parameter
 * (nor `body` or `requestBody`) takes it. An operation that moves a file
 * (`transfersFile`) takes it just before its progress handler, which stays
 * last so a trailing closure (Swift) or lambda (Kotlin) still reaches it; its
 * value replaces `ClientConfiguration.timeout` for that call, per attempt.
 */
export function timeoutParameterName(operation: Operation): string {
	return freeName(takenNames(operation), 'timeout', 'transferTimeout')
}
