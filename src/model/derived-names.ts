import { camelCase, pascalCase, pointerToken } from '@/model/naming.js'
import type {
	EnumCase,
	MoldaDocument,
	NamedSchema,
	Operation,
	Schema,
	Tag,
	UnionVariant,
} from '@/model/types.js'

/**
 * Every name a platform would otherwise invent on its own: enum cases, union
 * cases, request shapes, the tag APIs, the error-code enums and the client
 * facade. The model owns them, so iOS and Android differ only in casing
 * (Swift `available`, Kotlin `Available`) and keyword escaping.
 */

/**
 * Members every generated open enum already has on one platform or the
 * other: Swift's `unknown(_:)`, `rawValue`, `isKnown`, `resolved`,
 * `fallback`, `knownCases`, `knownRawValues`; Kotlin's `raw`, `Unknown`,
 * `Serializer`, `Companion`; on both, the labels' `labelKey`, `label`,
 * `option` and `options`. A value whose case would take one of them gets
 * `Value` after it.
 */
export const OPEN_ENUM_MEMBERS: ReadonlySet<string> = new Set([
	'companion',
	'fallback',
	'isKnown',
	'knownCases',
	'knownRawValues',
	'label',
	'labelKey',
	'option',
	'options',
	'raw',
	'rawValue',
	'resolved',
	'serializer',
	'unknown',
])

/** What a union declares besides its cases: `unknown` on both platforms, Kotlin's `Serializer` and `Companion`. */
export const OPEN_UNION_MEMBERS: ReadonlySet<string> = new Set([
	'companion',
	'serializer',
	'unknown',
])

function upperFirst(name: string): string {
	return name.charAt(0).toUpperCase() + name.slice(1)
}

/** `name` unless `used` has it, else `<name><position>` (again until free). */
function claimUnique(
	name: string,
	position: number,
	used: Set<string>,
): string {
	let candidate = name

	while (used.has(candidate)) {
		candidate = `${candidate}${position}`
	}

	used.add(candidate)

	return candidate
}

/**
 * The base name of one enum value, before duplicates are numbered:
 *
 * - a string is camelCase (`console:member.invite` → `consoleMemberInvite`);
 * - a name that would open with a digit gets `value` in front: the integer
 *   `1` and the string `"1"` are `value1`, `-1` is `valueMinus1`, `2fa` is
 *   `value2fa`;
 * - a value with no letter or digit (`""`, `"+"`) is `value<position>`;
 * - a name an open enum already uses (`unknown`, `rawValue`, …) gets `Value`
 *   after it until it is free: `unknownValue`, and `raw` → `rawValueValue`
 *   (`rawValue` is taken too).
 */
export function enumCaseBase(value: string | number, position: number): string {
	let name: string

	if (typeof value === 'number') {
		const digits = String(Math.abs(value)).replaceAll(/[^0-9]/g, '')

		name = value < 0 ? `valueMinus${digits}` : `value${digits}`
	} else {
		name = camelCase(value)

		if (name.startsWith('_')) {
			name = `value${upperFirst(name.slice(1))}`
		}
	}

	if (name === '') {
		name = `value${position}`
	}

	// `raw` → `rawValue` is a member too: `Value` goes on until the name is free.
	while (OPEN_ENUM_MEMBERS.has(name)) {
		name = `${name}Value`
	}

	return name
}

/**
 * The case of each value, in order; a base taken by an earlier value gets its
 * 1-based position after it. With `typeName`, a case spelled like the type
 * itself (`kind` in `Kind`) gets `Value` after it: Kotlin nests each case in
 * the type, and a nested `Kind` inside `Kind` hides it.
 */
export function enumCases(
	values: (string | number)[],
	typeName?: string,
): EnumCase[] {
	const own = typeName === undefined ? undefined : camelCase(typeName)
	const used = new Set<string>()

	return values.map((value, index) => {
		let base = enumCaseBase(value, index + 1)

		while (base === own || OPEN_ENUM_MEMBERS.has(base)) {
			base = `${base}Value`
		}

		return {
			name: claimUnique(base, index + 1, used),
			value,
		}
	})
}

/**
 * The base name of one union variant, before duplicates are numbered: a
 * reference is its schema's name in camelCase without the union's name in
 * front when the rest opens a word (`PetCat` in `Pet` → `cat`,
 * `PaymentVariant1` in `Payment` → `variant1`, `Cat` → `cat`); any other
 * variant (an inline scalar or list) is `variant<position>`, the same words
 * the builder names an inline object variant with (`<Union>Variant<N>`). A
 * name the union already uses (`unknown`) gets `Value` after it.
 */
export function unionVariantBase(
	unionName: string,
	schema: Schema,
	position: number,
): string {
	let name: string

	if (schema.kind === 'ref') {
		const rest = schema.name.startsWith(unionName)
			? schema.name.slice(unionName.length)
			: ''

		name = camelCase(/^[A-Z]/.test(rest) ? rest : schema.name)
	} else {
		name = `variant${position}`
	}

	if (name === '' || name.startsWith('_')) {
		name = `variant${position}`
	}

	return OPEN_UNION_MEMBERS.has(name) ? `${name}Value` : name
}

/** The cases of a union, in order; a base taken by an earlier variant gets its 1-based position after it. */
export function unionVariants(
	unionName: string,
	schemas: Schema[],
): UnionVariant[] {
	const own = camelCase(unionName)
	const used = new Set<string>()

	return schemas.map((schema, index) => {
		let base = unionVariantBase(unionName, schema, index + 1)

		// A case spelled like the union itself would hide it inside Kotlin's sealed interface.
		while (base === own || OPEN_UNION_MEMBERS.has(base)) {
			base = `${base}Value`
		}

		return {
			name: claimUnique(base, index + 1, used),
			schema,
		}
	})
}

/** `pet` → `PetApi`, `userProfile` → `UserProfileApi`: the type holding a tag's operations. */
export function tagTypeName(identifier: string): string {
	return `${pascalCase(identifier)}Api`
}

/** `createOrder` → `CreateOrderErrorCode`: the open enum of an operation's catalogue codes. */
export function errorCodeTypeName(operationName: string): string {
	return `${pascalCase(operationName)}ErrorCode`
}

/** The title in PascalCase plus `Api`: `Acme · console` → `AcmeConsoleApi`. */
export function facadeName(title: string): string {
	return `${pascalCase(title)}Api`
}

/** `Pet` → `PetRequest`. */
export function requestShapeName(name: string): string {
	return `${name}Request`
}

/** The schema names `schema` refers to on the request side, without following them: readOnly properties left out. */
function requestReferences(schema: Schema): string[] {
	switch (schema.kind) {
		case 'ref':
			return [
				schema.name,
			]
		case 'array':
			return requestReferences(schema.items)
		case 'map':
			return requestReferences(schema.values)
		case 'object':
			return schema.properties
				.filter((property) => !property.readOnly)
				.flatMap((property) => requestReferences(property.schema))
		case 'union':
			return schema.variants.flatMap((variant) =>
				requestReferences(variant.schema),
			)
		default:
			return []
	}
}

/**
 * The named schemas a request body reaches, by name: through references,
 * items, map values, union variants and properties that are not readOnly
 * (the client never sends a readOnly property, so what only one of them
 * holds is never sent). A plugin reads it as `NamedSchema.reachedByRequest`:
 * an optional nullable property of a schema the client sends is a `Field`, so
 * absent and `null` stay apart.
 */
export function requestReached(
	schemas: NamedSchema[],
	operations: Operation[],
): Set<string> {
	const byName = new Map(
		schemas.map((named) => [
			named.name,
			named,
		]),
	)
	const reached = new Set<string>()
	const pending = operations.flatMap((operation) =>
		operation.body ? requestReferences(operation.body.schema) : [],
	)

	while (pending.length > 0) {
		const name = pending.pop()!

		if (reached.has(name) || !byName.has(name)) {
			continue
		}

		reached.add(name)
		pending.push(...requestReferences(byName.get(name)!.schema))
	}

	return reached
}

/**
 * The named schemas that get a request shape (`<Name>Request`), by name.
 *
 * A schema a request body reaches (`requestReached`) gets one when it is
 * an object with a readOnly property or a required writeOnly one, or when its
 * request side refers to a schema that gets one (up to a fixed point; an
 * alias such as `Pets = [Pet]` gets `PetsRequest = [PetRequest]`). `<Name>`
 * is then the server's shape and `<Name>Request` the client's: no readOnly
 * property, writeOnly ones as declared.
 */
export function requestShapes(
	schemas: NamedSchema[],
	operations: Operation[],
	reached: ReadonlySet<string> = requestReached(schemas, operations),
): Map<string, string> {
	const byName = new Map(
		schemas.map((named) => [
			named.name,
			named,
		]),
	)
	const needing = new Set<string>()

	for (const name of reached) {
		const schema = byName.get(name)!.schema

		if (
			schema.kind === 'object' &&
			schema.properties.some(
				(property) =>
					property.readOnly || (property.writeOnly && property.required),
			)
		) {
			needing.add(name)
		}
	}

	let changed = true

	while (changed) {
		changed = false

		for (const name of [
			...reached,
		].sort()) {
			if (needing.has(name)) {
				continue
			}

			const refers = requestReferences(byName.get(name)!.schema).some(
				(reference) => needing.has(reference),
			)

			if (refers) {
				needing.add(name)
				changed = true
			}
		}
	}

	return new Map(
		[
			...needing,
		]
			.sort()
			.map((name) => [
				name,
				requestShapeName(name),
			]),
	)
}

/** One top-level type name and what claims it: `the schema Pet`, `the operations of the tag Pet`. */
export type TypeNameClaim = {
	name: string
	owner: string
	/** The JSON pointer a build error points at. */
	location: string
}

/**
 * Every top-level type a platform declares besides the facade, in the order
 * they are claimed: the schemas, their request shapes, the tag APIs and the
 * error-code enums. They share one namespace.
 */
export function typeNameClaims(
	schemas: NamedSchema[],
	tags: Tag[],
	operations: Operation[],
	schemaLocation: (name: string) => string = () => '#/components/schemas',
): TypeNameClaim[] {
	return [
		...schemas.map((named) => ({
			location: schemaLocation(named.name),
			name: named.name,
			owner: `the schema ${named.name}`,
		})),
		...schemas.flatMap((named) =>
			named.requestName === undefined
				? []
				: [
						{
							location: schemaLocation(named.name),
							name: named.requestName,
							owner: `the request shape of ${named.name}`,
						},
					],
		),
		...tags.map((tag) => ({
			location: '#/tags',
			name: tag.typeName,
			owner: `the operations of the tag ${tag.name}`,
		})),
		...operations.flatMap((operation) =>
			operation.errorCodes.length === 0
				? []
				: [
						{
							location: `#/paths/${pointerToken(operation.path)}/${operation.method}`,
							name: errorCodeTypeName(operation.name),
							owner: `the error codes of ${operation.id}`,
						},
					],
		),
	]
}

/** The message of two claims on one type name. */
export function typeNameCollision(
	previous: string,
	owner: string,
	name: string,
): string {
	return `${previous} and ${owner} would both be the type ${name}; rename one of them`
}

/**
 * Every top-level type name a platform declares for `document`, each with
 * what claims it, the client facade included: `facade` is the plugin option,
 * else the model's `facadeName`. The builder already refuses two schemas,
 * request shapes, tag APIs or error-code enums on one name; the facade is
 * checked here because a plugin option chooses it. Both platforms call this,
 * so they refuse the same documents with the same message.
 */
export function declaredTypeNames(
	document: MoldaDocument,
	facade: string = document.facadeName,
): Map<string, string> {
	const owners = new Map<string, string>()
	const claims = [
		...typeNameClaims(document.schemas, document.tags, document.operations),
		{
			location: '#/info/title',
			name: facade,
			owner: `the client facade ${facade}`,
		},
	]

	for (const claim of claims) {
		const previous = owners.get(claim.name)

		if (previous !== undefined) {
			throw new Error(typeNameCollision(previous, claim.owner, claim.name))
		}

		owners.set(claim.name, claim.owner)
	}

	return owners
}
