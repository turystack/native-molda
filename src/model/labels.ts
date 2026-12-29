import type {
	MoldaDocument,
	NamedSchema,
	Operation,
	Schema,
	Tag,
} from '@/model/types.js'

/**
 * The i18n keys of enum labels (decided 2026-11-22). Every generated enum
 * value has a stable key the app's words are looked up by:
 *
 *     <namespace>.enums.<TypeName>.<case>     order.enums.OrderStatus.shipped
 *
 * - `namespace` is the identifier of the tag that owns the enum: the tag of
 *   the first operation, in the model's order (tag, then id), whose
 *   parameters, body or responses reach it, through references, items, map
 *   values, variants and every property. An error-code enum belongs to its
 *   operation's tag.
 * - `TypeName` is the enum's type name, the same on both platforms.
 * - `case` is the model's case name (`EnumCase.name`, camelCase), never the
 *   raw value: a wire value may hold `.` or `:` (`console:member.invite`),
 *   which nested message files read as more levels.
 *
 * A value the build does not know has the one generic key `UNKNOWN_ENUM_LABEL_KEY`.
 */
export const UNKNOWN_ENUM_LABEL_KEY = 'molda.enums.unknown'

/**
 * Where native-i18n keeps a validation issue's words (decided 2026-11-22): an
 * issue's `messageKey` (`too_small`, `invalid_email`) is the code react-i18n's
 * `transfer.rowError(code)` reads, and native-i18n ships each of those words
 * as `transfer.rowError.<code>`. With `nativeI18n: true` both platforms look
 * an issue's message up as this prefix plus its `messageKey`.
 */
export const VALIDATION_MESSAGE_PREFIX = 'transfer.rowError.'

/** `order.enums.OrderStatus.shipped`. */
export function enumLabelKey(
	namespace: string,
	typeName: string,
	caseName: string,
): string {
	return `${namespace}.enums.${typeName}.${caseName}`
}

/** The schema names `schema` refers to, without following them: every property, item, map value and variant. */
function references(schema: Schema): string[] {
	switch (schema.kind) {
		case 'ref':
			return [
				schema.name,
			]
		case 'array':
			return references(schema.items)
		case 'map':
			return references(schema.values)
		case 'object':
			return schema.properties.flatMap((property) =>
				references(property.schema),
			)
		case 'union':
			return schema.variants.flatMap((variant) => references(variant.schema))
		default:
			return []
	}
}

/** The schemas an operation names directly: its parameters, its body and every response. */
function operationReferences(operation: Operation): string[] {
	return [
		...operation.parameters.flatMap((parameter) =>
			references(parameter.schema),
		),
		...(operation.body ? references(operation.body.schema) : []),
		...operation.responses.flatMap((response) =>
			response.schema ? references(response.schema) : [],
		),
	]
}

/**
 * The label namespace of every named enum, by schema name: the identifier of
 * the tag of the first operation (in the order given, the model's) that
 * reaches it. `operations` must be sorted as the model sorts them.
 */
export function labelNamespaces(
	schemas: NamedSchema[],
	operations: Operation[],
	tags: Tag[],
): Map<string, string> {
	const byName = new Map(
		schemas.map((named) => [
			named.name,
			named,
		]),
	)
	const identifiers = new Map(
		tags.map((tag) => [
			tag.name,
			tag.identifier,
		]),
	)
	const namespaces = new Map<string, string>()

	for (const operation of operations) {
		const namespace = identifiers.get(operation.tag) ?? operation.tag
		const seen = new Set<string>()
		const pending = operationReferences(operation)

		while (pending.length > 0) {
			const name = pending.pop()!
			const named = byName.get(name)

			if (seen.has(name) || !named) {
				continue
			}

			seen.add(name)

			if (named.schema.kind === 'enum' && !namespaces.has(name)) {
				namespaces.set(name, namespace)
			}

			pending.push(...references(named.schema))
		}
	}

	return namespaces
}

/** One enum's label keys, as both platforms write them: each case's, in order. */
export type EnumLabels = {
	typeName: string
	namespace: string
	cases: {
		name: string
		value: string | number
		labelKey: string
	}[]
}

/** The label keys of every enum the platforms generate: the named enums and the error-code enums. */
export function enumLabels(document: MoldaDocument): EnumLabels[] {
	const labels: EnumLabels[] = []

	for (const named of document.schemas) {
		if (named.schema.kind !== 'enum' || named.labelNamespace === undefined) {
			continue
		}

		const namespace = named.labelNamespace

		labels.push({
			cases: named.schema.cases.map((entry) => ({
				labelKey: enumLabelKey(namespace, named.name, entry.name),
				name: entry.name,
				value: entry.value,
			})),
			namespace,
			typeName: named.name,
		})
	}

	for (const operation of document.operations) {
		const type = operation.errorCodeType

		if (!type) {
			continue
		}

		labels.push({
			cases: type.cases.map((entry) => ({
				labelKey: enumLabelKey(type.labelNamespace, type.name, entry.name),
				name: entry.name,
				value: entry.value,
			})),
			namespace: type.labelNamespace,
			typeName: type.name,
		})
	}

	return labels
}
