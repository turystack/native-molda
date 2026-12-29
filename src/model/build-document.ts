import type { OpenApiDocument } from '@/input/load-input.js'
import {
	enumCases,
	errorCodeTypeName,
	facadeName,
	requestReached,
	requestShapes,
	tagTypeName,
	typeNameClaims,
	typeNameCollision,
	unionVariants,
} from '@/model/derived-names.js'
import type { MoldaModelProblem } from '@/model/errors.js'
import { MoldaModelError } from '@/model/errors.js'
import { type Filter, keepsOperation } from '@/model/filter.js'
import { labelNamespaces } from '@/model/labels.js'
import {
	camelCase,
	operationIdFromPath,
	pascalCase,
	pointerToken,
	unescapePointerToken,
} from '@/model/naming.js'
import { resolvePagination } from '@/model/pagination.js'
import type {
	BodyContentType,
	DiscriminatorMapping,
	HttpMethod,
	IdempotencyKey,
	MoldaDocument,
	NamedSchema,
	NumericBounds,
	Operation,
	Pagination,
	Parameter,
	ParameterLocation,
	Property,
	RequestBody,
	Response,
	Schema,
	SchemaAnnotations,
	StringFormat,
	Tag,
} from '@/model/types.js'

export type BuildDocumentOptions = {
	filter?: Filter
	/**
	 * Called once per warning: something the model builds but an app would
	 * not expect (an inline union variant no discriminator value selects).
	 * `generate` passes the logger's `warn`.
	 */
	warn?: (message: string) => void
}

type RawSchema = Record<string, unknown>

/** One property of an object being built: its raw schema and where it sits. */
type RawProperty = {
	wireName: string
	raw: unknown
	location: string
}

/** An object as `allOf` flattening sees it, before any property is built. */
type RawObject = {
	properties: RawProperty[]
	required: Set<string>
}

type NamedEntry = {
	named: NamedSchema
	location: string
	/** Stable JSON of the named schema: two claims on one name agree only when it matches. */
	signature: string
}

type BuildContext = {
	root: OpenApiDocument
	problems: MoldaModelProblem[]
	named: Map<string, NamedEntry>
	/** Raw component name → its PascalCase name. */
	componentNames: Map<string, string>
	/** PascalCase name → the raw component name that claimed it first. */
	componentOwners: Map<string, string>
	componentQueue: string[]
	/** Error codes each component declares in its own tree, by component name. */
	componentCodes: Map<string, Set<string>>
	/** Components each component references, by component name. */
	componentReferences: Map<string, Set<string>>
	/** Where the codes of the part being built go; unset outside error responses and components. */
	codeSink: Set<string> | undefined
	/** Where the component references of the part being built go. */
	referenceSink: Set<string> | undefined
	/** Internal non-component pointers being inlined, to stop a cycle among them. */
	resolving: string[]
	/** What the build reports without failing, in order; repeats are told once. */
	warnings: string[]
}

const HTTP_METHODS: HttpMethod[] = [
	'get',
	'post',
	'put',
	'patch',
	'delete',
]

const STRING_FORMATS = new Set<string>([
	'date',
	'date-time',
	'uuid',
	'uri',
	'email',
	'byte',
	'binary',
	'decimal',
	'duration',
	'ipv4',
	'ipv6',
])

const INT32_FORMATS = new Set([
	'int8',
	'int16',
	'int32',
	'uint8',
	'uint16',
])

/** Keys that only describe a schema; a member made of nothing else adds no structure. */
const ANNOTATION_KEYS = new Set([
	'description',
	'title',
	'deprecated',
	'default',
	'example',
	'examples',
	'readOnly',
	'writeOnly',
	'nullable',
	'externalDocs',
	'xml',
	'$comment',
])

const COMPONENT_SCHEMA_REFERENCE = /^#\/components\/schemas\/([^/]+)$/

/** Extensions the model reads itself; every other `x-*` lands in `Operation.extensions`. */
const MODELLED_EXTENSIONS = new Set([
	'x-pagination',
	'x-error-codes',
])

function isRecord(value: unknown): value is Record<string, unknown> {
	if (typeof value !== 'object' || value === null) {
		return false
	}

	const isArray = Array.isArray(value)

	return !isArray
}

/** Code-point order, so the result never depends on the machine's locale. */
function compareText(left: string, right: string): number {
	if (left < right) {
		return -1
	}

	return left > right ? 1 : 0
}

function stableStringify(value: unknown): string {
	if (Array.isArray(value)) {
		return `[${value.map(stableStringify).join(',')}]`
	}

	if (isRecord(value)) {
		const entries = Object.keys(value)
			.filter((key) => value[key] !== undefined)
			.sort(compareText)
			.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`)

		return `{${entries.join(',')}}`
	}

	if (value instanceof RegExp) {
		return JSON.stringify(String(value))
	}

	return JSON.stringify(value) ?? 'undefined'
}

/** A pointer token as written in a `$ref`: percent-encoded, then `~1` / `~0` escaped. */
function decodeToken(token: string): string {
	let decoded = token

	try {
		decoded = decodeURIComponent(token)
	} catch {
		decoded = token
	}

	return unescapePointerToken(decoded)
}

function report(
	context: BuildContext,
	message: string,
	...locations: string[]
): void {
	context.problems.push({
		locations,
		message,
	})
}

function isAnnotationOnly(raw: unknown): boolean {
	if (!isRecord(raw)) {
		return raw === true || raw === undefined
	}

	return Object.keys(raw).every(
		(key) => ANNOTATION_KEYS.has(key) || key.startsWith('x-'),
	)
}

function annotationsOf(raw: RawSchema): SchemaAnnotations {
	return {
		...(raw.default !== undefined
			? {
					default: raw.default,
				}
			: {}),
		...(raw.deprecated === true
			? {
					deprecated: true,
				}
			: {}),
		...(typeof raw.description === 'string' && raw.description !== ''
			? {
					description: raw.description,
				}
			: {}),
		...(raw.nullable === true
			? {
					nullable: true,
				}
			: {}),
	}
}

/** `annotations` over `schema`; a later annotation wins, `nullable` sticks once set. */
function annotate(schema: Schema, annotations: SchemaAnnotations): Schema {
	const nullable = schema.nullable === true || annotations.nullable === true

	return {
		...schema,
		...annotations,
		...(nullable
			? {
					nullable: true,
				}
			: {}),
	}
}

/** Follows a `#/...` pointer inside the (bundled) document. */
function resolvePointer(
	context: BuildContext,
	reference: string,
	location: string,
): unknown {
	if (!reference.startsWith('#')) {
		report(
			context,
			`${location} points at ${reference}, which was not bundled; Molda resolves only references it can read`,
			location,
		)
		return undefined
	}

	const tokens = reference
		.slice(1)
		.split('/')
		.filter((token) => token !== '')
		.map(decodeToken)
	let value: unknown = context.root

	for (const token of tokens) {
		if (isRecord(value)) {
			value = Object.hasOwn(value, token) ? value[token] : undefined
			continue
		}

		if (Array.isArray(value)) {
			value = value[Number(token)]
			continue
		}

		value = undefined
		break
	}

	if (value === undefined) {
		report(
			context,
			`${location} points at ${reference}, which does not exist`,
			location,
		)
	}

	return value
}

/** Follows `$ref` chains of non-schema objects (parameters, bodies, responses, path items). */
function dereference(
	context: BuildContext,
	value: unknown,
	location: string,
): {
	value: unknown
	location: string
} {
	let current = value
	let currentLocation = location
	const seen: string[] = []

	while (isRecord(current) && typeof current.$ref === 'string') {
		const reference = current.$ref
		const cycle = seen.includes(reference)

		if (cycle) {
			report(
				context,
				`${location} is a $ref cycle through ${reference}`,
				location,
			)
			return {
				location: currentLocation,
				value: undefined,
			}
		}

		seen.push(reference)
		current = resolvePointer(context, reference, currentLocation)
		currentLocation = reference
	}

	return {
		location: currentLocation,
		value: current,
	}
}

function componentSchemas(context: BuildContext): Record<string, unknown> {
	const components = context.root.components

	if (!isRecord(components) || !isRecord(components.schemas)) {
		return {}
	}

	return components.schemas
}

/** Names a component and queues it to be built; the name is all a reference needs. */
function claimComponent(
	context: BuildContext,
	rawName: string,
	location: string,
): string {
	const known = context.componentNames.get(rawName)

	if (known !== undefined) {
		context.referenceSink?.add(known)
		return known
	}

	const name = pascalCase(rawName)
	const schemas = componentSchemas(context)
	const exists = Object.hasOwn(schemas, rawName)

	if (!exists) {
		report(
			context,
			`${location} references #/components/schemas/${rawName}, which does not exist`,
			location,
		)
	}

	if (name === '') {
		report(
			context,
			`The component schema "${rawName}" has no letter or digit to name a type with`,
			`#/components/schemas/${pointerToken(rawName)}`,
		)
	}

	const owner = context.componentOwners.get(name)

	if (owner !== undefined && owner !== rawName) {
		report(
			context,
			`The component schemas "${owner}" and "${rawName}" both become the type ${name}; rename one`,
			`#/components/schemas/${pointerToken(owner)}`,
			`#/components/schemas/${pointerToken(rawName)}`,
		)
		context.componentNames.set(rawName, name)
		return name
	}

	context.componentNames.set(rawName, name)
	context.componentOwners.set(name, rawName)
	context.referenceSink?.add(name)

	if (exists) {
		context.componentQueue.push(rawName)
	}

	return name
}

function register(
	context: BuildContext,
	name: string,
	schema: Schema,
	location: string,
): void {
	const { deprecated, description, ...structure } = schema
	const named: NamedSchema = {
		name,
		schema: structure,
		...(deprecated
			? {
					deprecated,
				}
			: {}),
		...(description
			? {
					description,
				}
			: {}),
	}
	const signature = stableStringify(named)
	const existing = context.named.get(name)

	if (!existing) {
		context.named.set(name, {
			location,
			named,
			signature,
		})
		return
	}

	if (existing.signature !== signature) {
		report(
			context,
			`Two different schemas are both named ${name}: ${existing.location} and ${location}; give one of them another name`,
			existing.location,
			location,
		)
	}
}

/**
 * Builds a schema in a position that has a name to give (`slot`). An inline
 * object, enum or union becomes a `NamedSchema` under that name and the
 * position holds a reference to it; `nullable` and `default` stay with the
 * position, since another position may use the same type without them.
 */
function buildSchema(
	context: BuildContext,
	raw: unknown,
	location: string,
	slot: string,
): Schema {
	const body = buildBody(context, raw, location, slot, false)
	const nameable =
		body.kind === 'object' || body.kind === 'enum' || body.kind === 'union'

	if (!nameable) {
		return body
	}

	const {
		default: defaultValue,
		deprecated,
		description,
		nullable,
		...structure
	} = body

	register(
		context,
		slot,
		{
			...structure,
			...(deprecated
				? {
						deprecated,
					}
				: {}),
			...(description
				? {
						description,
					}
				: {}),
		} as Schema,
		location,
	)
	context.referenceSink?.add(slot)

	return annotate(
		{
			kind: 'ref',
			name: slot,
		},
		{
			...(defaultValue !== undefined
				? {
						default: defaultValue,
					}
				: {}),
			...(deprecated
				? {
						deprecated,
					}
				: {}),
			...(description
				? {
						description,
					}
				: {}),
			...(nullable
				? {
						nullable,
					}
				: {}),
		},
	)
}

/**
 * Removes the `null` forms (3.1 `type: [x, 'null']`, `type: 'null'`, a
 * `null` in `enum`, `const: null`) and turns `const` into a one-value enum.
 */
function normalize(raw: RawSchema): {
	raw: RawSchema
	nullable: boolean
} {
	const normalized: RawSchema = {
		...raw,
	}
	let nullable = raw.nullable === true

	delete normalized.nullable

	if (Array.isArray(normalized.type)) {
		const types = normalized.type.filter((type) => type !== 'null')

		if (types.length !== normalized.type.length) {
			nullable = true
		}

		if (types.length === 0) {
			delete normalized.type
		} else {
			normalized.type = types.length === 1 ? types[0] : types
		}
	} else if (normalized.type === 'null') {
		nullable = true
		delete normalized.type
	}

	if ('const' in normalized) {
		if (normalized.const === null) {
			nullable = true
		} else if (!('enum' in normalized)) {
			normalized.enum = [
				normalized.const,
			]
		}

		delete normalized.const
	}

	if (Array.isArray(normalized.enum)) {
		const values = normalized.enum.filter((value) => value !== null)

		if (values.length !== normalized.enum.length) {
			nullable = true
		}

		normalized.enum = values

		if (values.length === 0) {
			delete normalized.enum
		}
	}

	return {
		nullable,
		raw: normalized,
	}
}

function isNullBranch(raw: unknown): boolean {
	if (!isRecord(raw)) {
		return false
	}

	if (raw.type === 'null' || raw.const === null) {
		return true
	}

	const onlyNullEnum =
		Array.isArray(raw.enum) && raw.enum.length === 1 && raw.enum[0] === null
	const onlyNullType =
		Array.isArray(raw.type) && raw.type.length === 1 && raw.type[0] === 'null'

	return onlyNullEnum || onlyNullType
}

/**
 * Builds the structure of a schema without naming it. `ownsSlot` is true when
 * the caller registers the result under `slot` whatever its kind (a
 * component): array items and map values then need a name of their own.
 */
function buildBody(
	context: BuildContext,
	raw: unknown,
	location: string,
	slot: string,
	ownsSlot: boolean,
): Schema {
	if (raw === undefined || raw === true || raw === false) {
		return {
			kind: 'unknown',
		}
	}

	if (!isRecord(raw)) {
		report(context, `${location} is not a schema object`, location)
		return {
			kind: 'unknown',
		}
	}

	const { nullable, raw: normalized } = normalize(raw)
	const annotations = annotationsOf(normalized)
	const site: SchemaAnnotations = {
		...annotations,
		...(nullable
			? {
					nullable: true,
				}
			: {}),
	}

	if (typeof normalized.$ref === 'string') {
		return annotate(
			buildReference(context, normalized.$ref, location, slot, ownsSlot),
			site,
		)
	}

	if (Array.isArray(normalized.allOf)) {
		return annotate(
			buildAllOf(context, normalized, location, slot, ownsSlot),
			site,
		)
	}

	const unionKey = Array.isArray(normalized.oneOf)
		? 'oneOf'
		: Array.isArray(normalized.anyOf)
			? 'anyOf'
			: undefined

	if (unionKey) {
		return annotate(
			buildUnion(context, normalized, unionKey, location, slot, ownsSlot),
			site,
		)
	}

	if (Array.isArray(normalized.enum)) {
		return annotate(buildEnum(context, normalized, location), site)
	}

	return annotate(
		buildTyped(context, normalized, location, slot, ownsSlot),
		site,
	)
}

function buildReference(
	context: BuildContext,
	reference: string,
	location: string,
	slot: string,
	ownsSlot: boolean,
): Schema {
	const component = COMPONENT_SCHEMA_REFERENCE.exec(reference)?.[1]

	if (component !== undefined) {
		return {
			kind: 'ref',
			name: claimComponent(context, decodeToken(component), location),
		}
	}

	// A pointer to a schema that is not a component (`#/paths/...`, a
	// component's property) is inlined where it is used, named from there.
	const cycle = context.resolving.includes(reference)

	if (cycle) {
		report(
			context,
			`${location} reaches ${reference} again through $refs that are not components; move the schema to #/components/schemas`,
			location,
		)
		return {
			kind: 'unknown',
		}
	}

	const target = resolvePointer(context, reference, location)

	if (target === undefined) {
		return {
			kind: 'unknown',
		}
	}

	context.resolving.push(reference)

	const built = buildBody(context, target, reference, slot, ownsSlot)

	context.resolving.pop()

	return built
}

/**
 * Reads an object-shaped schema through `$ref` and nested `allOf` without
 * building anything; `undefined` when it is not an object.
 */
function collectObject(
	context: BuildContext,
	raw: unknown,
	location: string,
	seen: string[],
): RawObject | undefined {
	if (!isRecord(raw)) {
		return raw === true || raw === undefined
			? {
					properties: [],
					required: new Set(),
				}
			: undefined
	}

	if (typeof raw.$ref === 'string') {
		const cycle = seen.includes(raw.$ref)

		if (cycle) {
			report(
				context,
				`${location} is an allOf cycle through ${raw.$ref}`,
				location,
			)
			return undefined
		}

		const target = resolvePointer(context, raw.$ref, location)

		return collectObject(context, target, raw.$ref, [
			...seen,
			raw.$ref,
		])
	}

	const { raw: normalized } = normalize(raw)
	const hasProperties = isRecord(normalized.properties)
	const hasRequired = Array.isArray(normalized.required)
	const isObjectType =
		normalized.type === undefined || normalized.type === 'object'
	const hasAllOf = Array.isArray(normalized.allOf)
	const structural = !isAnnotationOnly(normalized)

	if (!isObjectType) {
		return undefined
	}

	const unsupported =
		structural &&
		!hasProperties &&
		!hasRequired &&
		!hasAllOf &&
		normalized.type !== 'object'

	if (unsupported) {
		return undefined
	}

	const collected: RawObject = {
		properties: [],
		required: new Set(),
	}

	const members = hasAllOf ? (normalized.allOf as unknown[]) : []

	for (const [index, member] of members.entries()) {
		const memberObject = collectObject(
			context,
			member,
			`${location}/allOf/${index}`,
			seen,
		)

		if (!memberObject) {
			return undefined
		}

		mergeObject(collected, memberObject)
	}

	if (hasProperties) {
		const properties = normalized.properties as Record<string, unknown>

		mergeObject(collected, {
			properties: Object.entries(properties).map(([wireName, value]) => ({
				location: `${location}/properties/${pointerToken(wireName)}`,
				raw: value,
				wireName,
			})),
			required: new Set(),
		})
	}

	if (hasRequired) {
		for (const name of normalized.required as unknown[]) {
			if (typeof name === 'string') {
				collected.required.add(name)
			}
		}
	}

	return collected
}

/** A later member's property replaces an earlier one in its first position. */
function mergeObject(target: RawObject, source: RawObject): void {
	for (const property of source.properties) {
		const index = target.properties.findIndex(
			(existing) => existing.wireName === property.wireName,
		)

		if (index === -1) {
			target.properties.push(property)
		} else {
			target.properties[index] = property
		}
	}

	for (const name of source.required) {
		target.required.add(name)
	}
}

/**
 * The codes a narrowing member pins on `code`, when `members` is one `$ref`
 * plus members that only narrow existing properties to an enum
 * (`allOf: [Exception, { properties: { code: { enum } } }]`).
 */
function narrowedCodes(
	context: BuildContext,
	members: unknown[],
	location: string,
):
	| {
			reference: string
			codes: string[]
	  }
	| undefined {
	const references = members.filter(
		(member) => isRecord(member) && typeof member.$ref === 'string',
	) as {
		$ref: string
	}[]

	if (references.length !== 1) {
		return undefined
	}

	const reference = references[0]!
	const narrowing = members.filter(
		(member) => member !== reference && !isAnnotationOnly(member),
	)

	if (narrowing.length === 0) {
		return undefined
	}

	const target = collectObject(context, reference, location, [])

	if (!target) {
		return undefined
	}

	const targetNames = new Set(
		target.properties.map((property) => property.wireName),
	)
	const codes: string[] = []

	for (const member of narrowing) {
		if (!isRecord(member) || !isRecord(member.properties)) {
			return undefined
		}

		const onlyNarrows = Object.keys(member).every(
			(key) =>
				key === 'properties' ||
				key === 'required' ||
				(key === 'type' && member.type === 'object') ||
				ANNOTATION_KEYS.has(key),
		)

		if (!onlyNarrows) {
			return undefined
		}

		// Requiring a property the referenced schema leaves optional changes
		// the type, so the members are flattened instead.
		const required = Array.isArray(member.required) ? member.required : []
		const addsRequired = required.some(
			(name) => typeof name !== 'string' || !target.required.has(name),
		)

		if (addsRequired) {
			return undefined
		}

		for (const [wireName, value] of Object.entries(member.properties)) {
			// Only the catalogue code may be narrowed: narrowing any other
			// property (`kind: dog`) makes a type of its own.
			if (
				wireName !== 'code' ||
				!targetNames.has(wireName) ||
				!isRecord(value)
			) {
				return undefined
			}

			const values = Array.isArray(value.enum)
				? value.enum
				: 'const' in value
					? [
							value.const,
						]
					: undefined
			const allStrings =
				values !== undefined &&
				values.length > 0 &&
				values.every((entry) => typeof entry === 'string')

			if (!allStrings) {
				return undefined
			}

			codes.push(...(values as string[]))
		}
	}

	return {
		codes,
		reference: reference.$ref,
	}
}

function buildAllOf(
	context: BuildContext,
	raw: RawSchema,
	location: string,
	slot: string,
	ownsSlot: boolean,
): Schema {
	const members = raw.allOf as unknown[]
	const narrowed = narrowedCodes(context, members, location)

	if (narrowed) {
		for (const code of narrowed.codes) {
			context.codeSink?.add(code)
		}

		return buildReference(context, narrowed.reference, location, slot, ownsSlot)
	}

	const { allOf: _, ...siblings } = raw
	const siblingsAddStructure =
		isRecord(siblings.properties) || Array.isArray(siblings.required)
	const structural = members
		.map((member, index) => ({
			location: `${location}/allOf/${index}`,
			member,
		}))
		.filter(({ member }) => !isAnnotationOnly(member))

	if (siblingsAddStructure) {
		structural.push({
			location,
			member: {
				properties: siblings.properties,
				required: siblings.required,
				type: 'object',
			},
		})
	}

	// A member made only of annotations (`description`) adds nothing to
	// flatten: their annotations are kept on the result.
	const memberAnnotations = members
		.filter((member) => isAnnotationOnly(member) && isRecord(member))
		.reduce<SchemaAnnotations>(
			(merged, member) => ({
				...annotationsOf(member as RawSchema),
				...merged,
			}),
			{},
		)

	if (structural.length === 0) {
		return annotate(
			{
				kind: 'unknown',
			},
			memberAnnotations,
		)
	}

	if (structural.length === 1) {
		const only = structural[0]!

		return annotate(
			buildBody(context, only.member, only.location, slot, ownsSlot),
			memberAnnotations,
		)
	}

	const flattened: RawObject = {
		properties: [],
		required: new Set(),
	}

	for (const { location: memberLocation, member } of structural) {
		const object = collectObject(context, member, memberLocation, [])

		if (!object) {
			report(
				context,
				`${memberLocation} is not an object, so its allOf cannot be flattened; Molda flattens allOf of objects only`,
				memberLocation,
			)
			return {
				kind: 'unknown',
			}
		}

		mergeObject(flattened, object)
	}

	return annotate(
		buildObject(context, flattened, location, slot),
		memberAnnotations,
	)
}

function buildUnion(
	context: BuildContext,
	raw: RawSchema,
	key: 'oneOf' | 'anyOf',
	location: string,
	slot: string,
	ownsSlot: boolean,
): Schema {
	const branches = (raw[key] as unknown[]).map((branch, index) => ({
		branch,
		location: `${location}/${key}/${index}`,
	}))
	const nonNull = branches.filter(({ branch }) => !isNullBranch(branch))
	const nullable = nonNull.length !== branches.length
	const nullableAnnotation: SchemaAnnotations = nullable
		? {
				nullable: true,
			}
		: {}
	const discriminatorRaw = raw.discriminator

	if (nonNull.length === 0) {
		return annotate(
			{
				kind: 'unknown',
			},
			nullableAnnotation,
		)
	}

	if (nonNull.length === 1 && discriminatorRaw === undefined) {
		const only = nonNull[0]!

		return annotate(
			buildBody(context, only.branch, only.location, slot, ownsSlot),
			nullableAnnotation,
		)
	}

	const variants = unionVariants(
		slot,
		nonNull.map(({ branch, location: branchLocation }, index) =>
			buildSchema(
				context,
				branch,
				branchLocation,
				`${slot}Variant${index + 1}`,
			),
		),
	)
	const discriminator = buildDiscriminator(
		context,
		discriminatorRaw,
		nonNull.map(({ branch }, index) => ({
			branch,
			built: variants[index]!.schema,
		})),
		location,
	)

	return {
		kind: 'union',
		variants,
		...(discriminator
			? {
					discriminator,
				}
			: {}),
		...nullableAnnotation,
	}
}

/**
 * The values an inline variant's discriminator property allows: the `const`
 * or `enum` of that property in the object the builder named for the variant.
 */
function inlineDiscriminatorValues(
	context: BuildContext,
	variant: Schema,
	property: string,
): string[] {
	const resolve = (schema: Schema | undefined): Schema | undefined => {
		let current = schema
		const seen = new Set<string>()

		while (current?.kind === 'ref' && !seen.has(current.name)) {
			seen.add(current.name)
			current = context.named.get(current.name)?.named.schema
		}

		return current
	}
	const target = resolve(variant)

	if (target?.kind !== 'object') {
		return []
	}

	const discriminating = resolve(
		target.properties.find((candidate) => candidate.wireName === property)
			?.schema,
	)

	return discriminating?.kind === 'enum'
		? discriminating.values.map(String)
		: []
}

function buildDiscriminator(
	context: BuildContext,
	raw: unknown,
	branches: {
		branch: unknown
		built: Schema
	}[],
	location: string,
):
	| {
			property: string
			mapping: DiscriminatorMapping[]
	  }
	| undefined {
	if (raw === undefined) {
		return undefined
	}

	const discriminatorLocation = `${location}/discriminator`

	if (!isRecord(raw) || typeof raw.propertyName !== 'string') {
		report(
			context,
			`${discriminatorLocation} has no propertyName`,
			discriminatorLocation,
		)
		return undefined
	}

	const mapping: DiscriminatorMapping[] = []

	if (raw.mapping !== undefined && !isRecord(raw.mapping)) {
		report(
			context,
			`${discriminatorLocation}/mapping is not an object`,
			`${discriminatorLocation}/mapping`,
		)
	}

	if (isRecord(raw.mapping)) {
		for (const [value, target] of Object.entries(raw.mapping)) {
			const entryLocation = `${discriminatorLocation}/mapping/${pointerToken(value)}`

			if (typeof target !== 'string') {
				report(context, `${entryLocation} is not a $ref`, entryLocation)
				continue
			}

			const component = target.startsWith('#')
				? COMPONENT_SCHEMA_REFERENCE.exec(target)?.[1]
				: target

			if (component === undefined) {
				report(
					context,
					`${entryLocation} maps to ${target}; a discriminator maps to #/components/schemas only`,
					entryLocation,
				)
				continue
			}

			mapping.push({
				schema: claimComponent(context, decodeToken(component), entryLocation),
				value,
			})
		}
	}

	// A variant the explicit mapping leaves out is still selected by its
	// component name, as OpenAPI defines.
	const mapped = new Set(mapping.map((entry) => entry.schema))

	for (const { branch } of branches) {
		const reference = isRecord(branch) ? branch.$ref : undefined
		const component =
			typeof reference === 'string'
				? COMPONENT_SCHEMA_REFERENCE.exec(reference)?.[1]
				: undefined

		if (component === undefined) {
			continue
		}

		const rawName = decodeToken(component)
		const schema = claimComponent(context, rawName, discriminatorLocation)
		const valueTaken = mapping.some((entry) => entry.value === rawName)

		if (mapped.has(schema) || valueTaken) {
			continue
		}

		mapping.push({
			schema,
			value: rawName,
		})
	}

	// An inline variant has no component name: it is selected by the `const`
	// or `enum` its own discriminator property declares.
	for (const { branch, built } of branches) {
		const isReference = isRecord(branch) && typeof branch.$ref === 'string'

		if (isReference || built.kind !== 'ref' || mapped.has(built.name)) {
			continue
		}

		const values = inlineDiscriminatorValues(context, built, raw.propertyName)

		if (values.length === 0) {
			context.warnings.push(
				`${location}: the inline variant ${built.name} declares no const or enum for the discriminator "${raw.propertyName}", so no value selects it and an answer of that shape decodes as the union's unknown case; give it a "${raw.propertyName}" const, or make it a component the mapping names`,
			)
		}

		for (const value of values) {
			if (!mapping.some((entry) => entry.value === value)) {
				mapping.push({
					schema: built.name,
					value,
				})
			}
		}
	}

	return {
		mapping,
		property: raw.propertyName,
	}
}

function buildEnum(
	context: BuildContext,
	raw: RawSchema,
	location: string,
): Schema {
	const values = raw.enum as unknown[]
	const allStrings = values.every((value) => typeof value === 'string')
	const allIntegers = values.every((value) => Number.isInteger(value))
	const allNumbers = values.every((value) => typeof value === 'number')
	const allBooleans = values.every((value) => typeof value === 'boolean')
	let valueType: 'string' | 'integer'
	let enumValues: (string | number)[]

	if (allStrings) {
		valueType = 'string'
		enumValues = values as string[]
	} else if (raw.type === 'string') {
		// YAML reads an unquoted `1` as a number; on a string enum it is the text `1`.
		const scalar = values.every((value) =>
			[
				'number',
				'boolean',
				'string',
			].includes(typeof value),
		)

		if (!scalar) {
			report(
				context,
				`${location} has an enum value that is not a string`,
				location,
			)
			return {
				kind: 'unknown',
			}
		}

		valueType = 'string'
		enumValues = values.map(String)
	} else if (allIntegers) {
		valueType = 'integer'
		enumValues = values as number[]
	} else if (allBooleans) {
		return {
			kind: 'boolean',
		}
	} else if (allNumbers) {
		return {
			format: numberFormat(raw.format),
			kind: 'number',
		}
	} else {
		report(
			context,
			`${location} mixes enum values of different types; Molda models string or integer enums`,
			location,
		)
		return {
			kind: 'unknown',
		}
	}

	const fallbackRaw = raw['x-fallback']
	let fallback: string | number | undefined

	if (fallbackRaw !== undefined) {
		const matches = enumValues.find(
			(value) =>
				value === fallbackRaw ||
				(valueType === 'string' && value === String(fallbackRaw)),
		)

		if (matches === undefined) {
			report(
				context,
				`${location} has x-fallback ${JSON.stringify(fallbackRaw)}, which is not one of its values`,
				location,
			)
		} else {
			fallback = matches
		}
	}

	return {
		cases: enumCases(enumValues),
		kind: 'enum',
		values: enumValues,
		valueType,
		...(fallback !== undefined
			? {
					fallback,
				}
			: {}),
	}
}

function numberFormat(format: unknown): 'float' | 'double' | 'decimal' {
	if (format === 'float' || format === 'decimal') {
		return format
	}

	return 'double'
}

/** 3.0 writes `exclusiveMinimum: true` beside `minimum`; 3.1 writes the bound itself. */
function numericBounds(raw: RawSchema): NumericBounds {
	const bounds: NumericBounds = {}
	const isNumber = (value: unknown): value is number =>
		typeof value === 'number'

	if (isNumber(raw.minimum)) {
		if (raw.exclusiveMinimum === true) {
			bounds.exclusiveMinimum = raw.minimum
		} else {
			bounds.minimum = raw.minimum
		}
	}

	if (isNumber(raw.maximum)) {
		if (raw.exclusiveMaximum === true) {
			bounds.exclusiveMaximum = raw.maximum
		} else {
			bounds.maximum = raw.maximum
		}
	}

	if (isNumber(raw.exclusiveMinimum)) {
		bounds.exclusiveMinimum = raw.exclusiveMinimum
	}

	if (isNumber(raw.exclusiveMaximum)) {
		bounds.exclusiveMaximum = raw.exclusiveMaximum
	}

	if (isNumber(raw.multipleOf)) {
		bounds.multipleOf = raw.multipleOf
	}

	return bounds
}

function stringFormat(raw: RawSchema): StringFormat | undefined {
	if (typeof raw.format === 'string' && STRING_FORMATS.has(raw.format)) {
		return raw.format as StringFormat
	}

	// 3.1 describes file content with `contentMediaType` / `contentEncoding`.
	if (raw.contentEncoding === 'base64') {
		return 'byte'
	}

	if (typeof raw.contentMediaType === 'string') {
		return 'binary'
	}

	return undefined
}

function buildTyped(
	context: BuildContext,
	raw: RawSchema,
	location: string,
	slot: string,
	ownsSlot: boolean,
): Schema {
	let type = raw.type

	if (Array.isArray(type)) {
		return buildMultiType(context, raw, type, location, slot)
	}

	if (type === undefined) {
		if (isRecord(raw.properties) || raw.additionalProperties !== undefined) {
			type = 'object'
		} else if (raw.items !== undefined) {
			type = 'array'
		} else {
			return {
				kind: 'unknown',
			}
		}
	}

	switch (type) {
		case 'string': {
			const format = stringFormat(raw)

			return {
				kind: 'string',
				...(format
					? {
							format,
						}
					: {}),
				...(typeof raw.minLength === 'number'
					? {
							minLength: raw.minLength,
						}
					: {}),
				...(typeof raw.maxLength === 'number'
					? {
							maxLength: raw.maxLength,
						}
					: {}),
				...(typeof raw.pattern === 'string'
					? {
							pattern: raw.pattern,
						}
					: {}),
			}
		}
		case 'integer': {
			const isInt32 =
				typeof raw.format === 'string' && INT32_FORMATS.has(raw.format)

			return {
				format: isInt32 ? 'int32' : 'int64',
				kind: 'integer',
				...numericBounds(raw),
			}
		}
		case 'number':
			return {
				format: numberFormat(raw.format),
				kind: 'number',
				...numericBounds(raw),
			}
		case 'boolean':
			return {
				kind: 'boolean',
			}
		case 'array':
			return {
				items: buildSchema(
					context,
					raw.items,
					`${location}/items`,
					ownsSlot ? `${slot}Item` : slot,
				),
				kind: 'array',
				...(typeof raw.minItems === 'number'
					? {
							minItems: raw.minItems,
						}
					: {}),
				...(typeof raw.maxItems === 'number'
					? {
							maxItems: raw.maxItems,
						}
					: {}),
				...(raw.uniqueItems === true
					? {
							uniqueItems: true,
						}
					: {}),
			}
		case 'object': {
			if (isRecord(raw.properties)) {
				const object = collectObject(context, raw, location, [])

				return buildObject(
					context,
					object ?? {
						properties: [],
						required: new Set(),
					},
					location,
					slot,
				)
			}

			if (raw.additionalProperties === false) {
				return {
					kind: 'object',
					properties: [],
				}
			}

			// No properties: the keys are data. 3.0 and 3.1 both default
			// `additionalProperties` to any value.
			return {
				kind: 'map',
				values: buildSchema(
					context,
					raw.additionalProperties,
					`${location}/additionalProperties`,
					ownsSlot ? `${slot}Value` : slot,
				),
			}
		}
		default:
			report(
				context,
				`${location} has type ${JSON.stringify(type)}, which is not a JSON Schema type`,
				location,
			)
			return {
				kind: 'unknown',
			}
	}
}

/** `type: [number, string]`: a union of one variant per type, each with the schema's own rules. */
function buildMultiType(
	context: BuildContext,
	raw: RawSchema,
	types: unknown[],
	location: string,
	slot: string,
): Schema {
	const { default: _, deprecated, description, type, ...rules } = raw

	return {
		kind: 'union',
		variants: unionVariants(
			slot,
			types.map((variantType, index) =>
				buildSchema(
					context,
					{
						...rules,
						type: variantType,
					},
					`${location}/type/${index}`,
					`${slot}Variant${index + 1}`,
				),
			),
		),
	}
}

/** `readOnly` / `writeOnly` on the property, or on the component it references. */
function propertyFlags(
	context: BuildContext,
	raw: unknown,
): {
	readOnly: boolean
	writeOnly: boolean
} {
	const own = isRecord(raw) ? raw : {}
	const component =
		typeof own.$ref === 'string'
			? COMPONENT_SCHEMA_REFERENCE.exec(own.$ref)?.[1]
			: undefined
	const referenced =
		component === undefined
			? {}
			: componentSchemas(context)[decodeToken(component)]
	const target = isRecord(referenced) ? referenced : {}

	return {
		readOnly: own.readOnly === true || target.readOnly === true,
		writeOnly: own.writeOnly === true || target.writeOnly === true,
	}
}

function buildObject(
	context: BuildContext,
	object: RawObject,
	location: string,
	ownName: string,
): Schema {
	const properties: Property[] = []
	const owners = new Map<string, string>()

	for (const property of object.properties) {
		const name = camelCase(property.wireName)
		const typeName = pascalCase(property.wireName)

		if (name === '') {
			report(
				context,
				`${property.location} is named "${property.wireName}", which has no letter or digit to make an identifier from`,
				property.location,
			)
			continue
		}

		const owner = owners.get(name)

		if (owner !== undefined) {
			report(
				context,
				`${location} has the properties "${owner}" and "${property.wireName}", which both become ${name}`,
				`${location}/properties/${pointerToken(owner)}`,
				property.location,
			)
			continue
		}

		owners.set(name, property.wireName)

		const flags = propertyFlags(context, property.raw)

		properties.push({
			name,
			readOnly: flags.readOnly,
			required: object.required.has(property.wireName),
			schema: buildSchema(
				context,
				property.raw,
				property.location,
				`${ownName}${typeName}`,
			),
			wireName: property.wireName,
			writeOnly: flags.writeOnly,
		})
	}

	return {
		kind: 'object',
		properties,
	}
}

function buildComponent(context: BuildContext, rawName: string): void {
	const name = context.componentNames.get(rawName)!
	const location = `#/components/schemas/${pointerToken(rawName)}`
	const codes = new Set<string>()
	const references = new Set<string>()

	context.codeSink = codes
	context.referenceSink = references

	const schema = buildBody(
		context,
		componentSchemas(context)[rawName],
		location,
		name,
		true,
	)

	context.codeSink = undefined
	context.referenceSink = undefined
	context.componentCodes.set(name, codes)
	context.componentReferences.set(name, references)
	register(context, name, schema, location)
}

function isJsonMediaType(mediaType: string): boolean {
	const essence = mediaType.split(';')[0]!.trim().toLowerCase()

	return essence === 'application/json' || essence.endsWith('+json')
}

/** The media type a request or response uses: JSON first, then the document's first. */
function pickMediaType(content: Record<string, unknown>): string | undefined {
	const mediaTypes = Object.keys(content)

	return mediaTypes.find(isJsonMediaType) ?? mediaTypes[0]
}

function buildRequestBody(
	context: BuildContext,
	raw: unknown,
	location: string,
	operationTypeName: string,
): RequestBody | undefined {
	const { location: bodyLocation, value } = dereference(context, raw, location)

	if (!isRecord(value) || !isRecord(value.content)) {
		return undefined
	}

	const content = value.content
	const mediaTypes = Object.keys(content)
	const essence = (mediaType: string) =>
		mediaType.split(';')[0]!.trim().toLowerCase()
	const ranked: [
		BodyContentType,
		string | undefined,
	][] = [
		[
			'json',
			mediaTypes.find(isJsonMediaType),
		],
		[
			'multipart',
			mediaTypes.find(
				(mediaType) => essence(mediaType) === 'multipart/form-data',
			),
		],
		[
			'form',
			mediaTypes.find(
				(mediaType) =>
					essence(mediaType) === 'application/x-www-form-urlencoded',
			),
		],
	]
	const chosen = ranked.find(([, mediaType]) => mediaType !== undefined)
	const required = value.required === true

	if (chosen) {
		const [contentType, mediaType] = chosen as [
			BodyContentType,
			string,
		]
		const media = content[mediaType]

		return {
			contentType,
			mediaType,
			required,
			schema: buildSchema(
				context,
				isRecord(media) ? media.schema : undefined,
				`${bodyLocation}/content/${pointerToken(mediaType)}/schema`,
				`${operationTypeName}Body`,
			),
		}
	}

	const mediaType = mediaTypes[0]

	if (mediaType === undefined) {
		return undefined
	}

	// Any other media type is sent as raw bytes, which only fits a schema
	// that is a string (or none at all).
	const media = content[mediaType]
	const schemaLocation = `${bodyLocation}/content/${pointerToken(mediaType)}/schema`
	const schema = buildSchema(
		context,
		isRecord(media) ? media.schema : undefined,
		schemaLocation,
		`${operationTypeName}Body`,
	)
	const sendsBytes = schema.kind === 'string' || schema.kind === 'unknown'

	if (!sendsBytes) {
		report(
			context,
			`${schemaLocation} is a ${schema.kind} sent as ${mediaType}; Molda sends JSON, multipart, form or raw bytes`,
			schemaLocation,
		)
	}

	return {
		contentType: 'binary',
		mediaType,
		required,
		schema,
	}
}

function errorCodesOf(
	context: BuildContext,
	value: unknown,
	location: string,
): string[] {
	if (value === undefined) {
		return []
	}

	const valid =
		Array.isArray(value) && value.every((code) => typeof code === 'string')

	if (!valid) {
		report(
			context,
			`${location}/x-error-codes must be a list of catalogue codes (strings)`,
			`${location}/x-error-codes`,
		)
		return []
	}

	return value as string[]
}

function paginationOf(
	context: BuildContext,
	value: unknown,
	location: string,
): Pagination | undefined {
	if (value === undefined) {
		return undefined
	}

	const valid =
		isRecord(value) &&
		value.mode === 'cursor' &&
		typeof value.items === 'string' &&
		typeof value.cursor === 'string'

	if (!valid) {
		report(
			context,
			`${location}/x-pagination must be { mode: 'cursor', items: <property>, cursor: <property> }`,
			`${location}/x-pagination`,
		)
		return undefined
	}

	// The steps are resolved once every schema is built (`resolvePagination`).
	return {
		cursor: value.cursor as string,
		cursorParameter: '',
		items: value.items as string,
		itemsPath: [],
		mode: 'cursor',
		nextCursorPath: [],
	}
}

function parseStatus(status: string): number | 'default' | undefined {
	if (status === 'default') {
		return 'default'
	}

	const isCode = /^[1-5][0-9][0-9]$/.test(status)

	return isCode ? Number(status) : undefined
}

function compareStatus(
	left: number | 'default',
	right: number | 'default',
): number {
	if (left === right) {
		return 0
	}

	if (left === 'default') {
		return 1
	}

	if (right === 'default') {
		return -1
	}

	return left - right
}

function isErrorStatus(status: number | 'default'): boolean {
	return status === 'default' || status >= 400
}

type PendingOperation = {
	operation: Operation
	location: string
	/** Components the error responses reference: their own codes join `errorCodes` once built. */
	errorReferences: Set<string>
	errorCodes: Set<string>
}

function buildResponses(
	context: BuildContext,
	raw: unknown,
	location: string,
	operationTypeName: string,
	pending: Pick<PendingOperation, 'errorCodes' | 'errorReferences'>,
): Response[] {
	if (!isRecord(raw)) {
		return []
	}

	const entries: {
		status: number | 'default'
		raw: unknown
		location: string
	}[] = []

	for (const [key, value] of Object.entries(raw)) {
		const status = parseStatus(key)
		const responseLocation = `${location}/${pointerToken(key)}`

		if (status === undefined) {
			report(
				context,
				`${responseLocation} is not a status Molda reads; use a three-digit status or default`,
				responseLocation,
			)
			continue
		}

		entries.push({
			location: responseLocation,
			raw: value,
			status,
		})
	}

	entries.sort((left, right) => compareStatus(left.status, right.status))

	const success = entries.find(
		({ status }) => typeof status === 'number' && status >= 200 && status < 300,
	)

	return entries.map(({ location: responseLocation, raw: value, status }) => {
		const { location: resolvedLocation, value: response } = dereference(
			context,
			value,
			responseLocation,
		)
		const isError = isErrorStatus(status)

		if (!isRecord(response)) {
			return {
				status,
			}
		}

		if (isError) {
			for (const code of errorCodesOf(
				context,
				response['x-error-codes'],
				resolvedLocation,
			)) {
				pending.errorCodes.add(code)
			}
		}

		const content = isRecord(response.content) ? response.content : {}
		const mediaType = pickMediaType(content)

		if (mediaType === undefined) {
			return {
				status,
			}
		}

		const media = content[mediaType]
		const slot =
			success?.status === status
				? `${operationTypeName}Response`
				: `${operationTypeName}Response${status === 'default' ? 'Default' : status}`

		context.codeSink = isError ? pending.errorCodes : undefined
		context.referenceSink = isError ? pending.errorReferences : undefined

		const schema = buildSchema(
			context,
			isRecord(media) ? media.schema : undefined,
			`${resolvedLocation}/content/${pointerToken(mediaType)}/schema`,
			slot,
		)

		context.codeSink = undefined
		context.referenceSink = undefined

		return {
			contentType: mediaType,
			schema,
			status,
		}
	})
}

function buildParameters(
	context: BuildContext,
	pathLevel: unknown,
	operationLevel: unknown,
	locations: {
		path: string
		operation: string
	},
	operationTypeName: string,
): Parameter[] {
	const merged = new Map<
		string,
		{
			raw: Record<string, unknown>
			location: string
		}
	>()

	for (const [list, listLocation] of [
		[
			pathLevel,
			`${locations.path}/parameters`,
		],
		[
			operationLevel,
			`${locations.operation}/parameters`,
		],
	] as const) {
		if (!Array.isArray(list)) {
			continue
		}

		for (const [index, entry] of list.entries()) {
			const { location, value } = dereference(
				context,
				entry,
				`${listLocation}/${index}`,
			)

			if (
				!isRecord(value) ||
				typeof value.name !== 'string' ||
				typeof value.in !== 'string'
			) {
				report(context, `${location} is not a parameter`, location)
				continue
			}

			merged.set(`${value.in}:${value.name}`, {
				location,
				raw: value,
			})
		}
	}

	const parameters: Parameter[] = []
	const owners = new Map<string, string>()

	for (const { location, raw } of merged.values()) {
		const placement = raw.in as string

		if (placement === 'cookie') {
			continue
		}

		if (
			placement !== 'path' &&
			placement !== 'query' &&
			placement !== 'header'
		) {
			report(
				context,
				`${location} is in "${placement}", which is not a parameter location`,
				location,
			)
			continue
		}

		const wireName = raw.name as string
		const name = camelCase(wireName)
		const owner = owners.get(name)

		if (name === '') {
			report(
				context,
				`${location} is named "${wireName}", which has no letter or digit to make an identifier from`,
				location,
			)
			continue
		}

		if (owner !== undefined) {
			report(
				context,
				`${locations.operation} has the parameters ${owner} and ${placement} "${wireName}", which both become ${name}`,
				locations.operation,
				location,
			)
			continue
		}

		owners.set(name, `${placement} "${wireName}"`)

		let schemaRaw = raw.schema
		let schemaLocation = `${location}/schema`

		if (schemaRaw === undefined && isRecord(raw.content)) {
			const mediaType = pickMediaType(raw.content)
			const media = mediaType ? raw.content[mediaType] : undefined

			schemaRaw = isRecord(media) ? media.schema : undefined
			schemaLocation = `${location}/content/${pointerToken(mediaType ?? '')}/schema`
		}

		const schema = buildSchema(
			context,
			schemaRaw,
			schemaLocation,
			`${operationTypeName}${pascalCase(wireName)}`,
		)
		const description =
			typeof raw.description === 'string' && raw.description !== ''
				? raw.description
				: undefined

		parameters.push({
			location: placement as ParameterLocation,
			name,
			required: placement === 'path' || raw.required === true,
			schema:
				description && !schema.description
					? {
							...schema,
							description,
						}
					: schema,
			wireName,
		})
	}

	return parameters
}

/** The header that makes a write safe to send twice, matched in any case. */
const IDEMPOTENCY_KEY_HEADER = 'idempotency-key'

/**
 * The operation's `Idempotency-Key` header parameter, when it declares one. A plain string
 * (no format, not nullable) is the client's to make when the caller gives none: the parameter
 * becomes optional, whatever `required` said, since the generated call always sends one.
 */
function idempotencyKeyOf(parameters: Parameter[]): {
	parameters: Parameter[]
	key: IdempotencyKey | undefined
} {
	const header = parameters.find(
		(parameter) =>
			parameter.location === 'header' &&
			parameter.wireName.toLowerCase() === IDEMPOTENCY_KEY_HEADER,
	)

	if (!header) {
		return {
			key: undefined,
			parameters,
		}
	}

	const generated =
		header.schema.kind === 'string' &&
		header.schema.format === undefined &&
		header.schema.nullable !== true

	return {
		key: {
			generated,
			parameter: header.name,
		},
		parameters: generated
			? parameters.map((parameter) =>
					parameter === header
						? {
								...parameter,
								required: false,
							}
						: parameter,
				)
			: parameters,
	}
}

/** Every component a component reaches, itself included. */
function reachableComponents(
	context: BuildContext,
	starts: Iterable<string>,
): Set<string> {
	const reached = new Set<string>()
	const queue = [
		...starts,
	]

	while (queue.length > 0) {
		const name = queue.pop()!

		if (reached.has(name)) {
			continue
		}

		reached.add(name)
		queue.push(...(context.componentReferences.get(name) ?? []))
	}

	return reached
}

/**
 * Builds the neutral model from a bundled OpenAPI 3.0 or 3.1 document. Throws
 * `MoldaModelError` listing every problem found, each with its locations.
 */
export function buildDocument(
	document: OpenApiDocument,
	options: BuildDocumentOptions = {},
): MoldaDocument {
	const context: BuildContext = {
		codeSink: undefined,
		componentCodes: new Map(),
		componentNames: new Map(),
		componentOwners: new Map(),
		componentQueue: [],
		componentReferences: new Map(),
		named: new Map(),
		problems: [],
		referenceSink: undefined,
		resolving: [],
		root: document,
		warnings: [],
	}
	const paths = isRecord(document.paths) ? document.paths : {}
	const pending: PendingOperation[] = []
	const operationIds = new Map<string, string>()
	const operationNames = new Map<string, string>()

	for (const [path, pathItemRaw] of Object.entries(paths)) {
		const pathLocation = `#/paths/${pointerToken(path)}`
		const { value: pathItem } = dereference(context, pathItemRaw, pathLocation)

		if (!isRecord(pathItem)) {
			continue
		}

		for (const method of HTTP_METHODS) {
			const raw = pathItem[method]

			if (!isRecord(raw)) {
				continue
			}

			const location = `${pathLocation}/${method}`
			const tags = Array.isArray(raw.tags)
				? raw.tags.filter((tag): tag is string => typeof tag === 'string')
				: []
			const id =
				typeof raw.operationId === 'string' && raw.operationId !== ''
					? raw.operationId
					: operationIdFromPath(method, path)
			const kept = keepsOperation(options.filter, {
				method,
				operationId: id,
				path,
				tags,
			})

			if (!kept) {
				continue
			}

			const idOwner = operationIds.get(id)

			if (idOwner !== undefined) {
				report(
					context,
					`Two operations have the id ${id}: ${idOwner} and ${location}; give one another operationId`,
					idOwner,
					location,
				)
				continue
			}

			operationIds.set(id, location)

			const tag = tags[0] ?? 'default'
			const name = camelCase(id)
			const nameKey = `${tag}\u0000${name}`
			const nameOwner = operationNames.get(nameKey)

			if (name === '') {
				report(
					context,
					`${location} has the id "${id}", which has no letter or digit to name a function with`,
					location,
				)
				continue
			}

			if (nameOwner !== undefined) {
				report(
					context,
					`Two operations of the tag ${tag} both become ${name}: ${nameOwner} and ${location}; give one another operationId`,
					nameOwner,
					location,
				)
				continue
			}

			operationNames.set(nameKey, location)

			const typeName = pascalCase(name)
			const errorCodes = new Set(
				errorCodesOf(context, raw['x-error-codes'], location),
			)
			const errorReferences = new Set<string>()
			const idempotency = idempotencyKeyOf(
				buildParameters(
					context,
					pathItem.parameters,
					raw.parameters,
					{
						operation: location,
						path: pathLocation,
					},
					typeName,
				),
			)
			const parameters = idempotency.parameters
			const body =
				raw.requestBody === undefined
					? undefined
					: buildRequestBody(
							context,
							raw.requestBody,
							`${location}/requestBody`,
							typeName,
						)
			const responses = buildResponses(
				context,
				raw.responses,
				`${location}/responses`,
				typeName,
				{
					errorCodes,
					errorReferences,
				},
			)
			const success = responses.find(
				({ status }) =>
					typeof status === 'number' && status >= 200 && status < 300,
			)
			const pagination = paginationOf(context, raw['x-pagination'], location)
			const extensions = Object.fromEntries(
				Object.keys(raw)
					.filter(
						(key) => key.startsWith('x-') && !MODELLED_EXTENSIONS.has(key),
					)
					.sort(compareText)
					.map((key) => [
						key,
						raw[key],
					]),
			)

			pending.push({
				errorCodes,
				errorReferences,
				location,
				operation: {
					errorCodes: [],
					extensions,
					id,
					method,
					name,
					parameters,
					path,
					responses,
					success,
					successStatuses: [
						...new Set(
							responses
								.map(({ status }) => status)
								.filter(
									(status): status is number =>
										typeof status === 'number' && status >= 200 && status < 300,
								),
						),
					],
					tag,
					...(typeof raw.summary === 'string' && raw.summary !== ''
						? {
								summary: raw.summary,
							}
						: {}),
					...(typeof raw.description === 'string' && raw.description !== ''
						? {
								description: raw.description,
							}
						: {}),
					...(raw.deprecated === true
						? {
								deprecated: true,
							}
						: {}),
					...(body
						? {
								body,
							}
						: {}),
					...(pagination
						? {
								pagination,
							}
						: {}),
					...(idempotency.key
						? {
								idempotencyKey: idempotency.key,
							}
						: {}),
				},
			})
		}
	}

	const built = new Set<string>()

	while (context.componentQueue.length > 0) {
		const rawName = context.componentQueue.shift()!

		if (built.has(rawName)) {
			continue
		}

		built.add(rawName)
		buildComponent(context, rawName)
	}

	const namedSchemas = new Map(
		[
			...context.named.values(),
		].map((entry) => [
			entry.named.name,
			entry.named,
		]),
	)

	for (const { location, operation } of pending) {
		if (!operation.pagination) {
			continue
		}

		const resolved = resolvePagination(operation, namedSchemas)

		if (typeof resolved === 'string') {
			report(
				context,
				`${location}/x-pagination: ${resolved}`,
				`${location}/x-pagination`,
			)
			continue
		}

		operation.pagination = {
			...operation.pagination,
			...resolved,
		}
	}

	const operations = pending.map(
		({ errorCodes, errorReferences, operation }) => {
			for (const component of reachableComponents(context, errorReferences)) {
				for (const code of context.componentCodes.get(component) ?? []) {
					errorCodes.add(code)
				}
			}

			const sortedCodes = [
				...errorCodes,
			].sort(compareText)

			return {
				...operation,
				errorCodes: sortedCodes,
				...(sortedCodes.length > 0
					? {
							errorCodeType: {
								cases: enumCases(
									sortedCodes,
									errorCodeTypeName(operation.name),
								),
								labelNamespace: camelCase(operation.tag),
								name: errorCodeTypeName(operation.name),
							},
						}
					: {}),
			}
		},
	)

	operations.sort(
		(left, right) =>
			compareText(left.tag, right.tag) || compareText(left.id, right.id),
	)

	const tags = buildTags(context, operations)

	reportAliasCycles(context)

	const schemas = [
		...context.named.values(),
	]
		.map((entry) => entry.named)
		.sort((left, right) => compareText(left.name, right.name))
	const reachedByRequest =
		context.problems.length > 0
			? new Set<string>()
			: requestReached(schemas, operations)
	const requestNames = requestShapes(schemas, operations, reachedByRequest)
	const namespaces = labelNamespaces(schemas, operations, tags)

	reportDerivedNameCollisions(context, schemas, requestNames, tags, operations)

	if (context.problems.length > 0) {
		const unique = new Map(
			context.problems.map((problem) => [
				problem.message,
				problem,
			]),
		)

		throw new MoldaModelError([
			...unique.values(),
		])
	}

	for (const warning of new Set(context.warnings)) {
		options.warn?.(warning)
	}

	const info = isRecord(document.info) ? document.info : {}
	const servers = Array.isArray(document.servers) ? document.servers : []

	const title = typeof info.title === 'string' ? info.title : ''

	return {
		facadeName: facadeName(title),
		operations,
		schemas: schemas.map((named) => {
			const requestName = requestNames.get(named.name)
			// An enum learns its own name only once it is named: a case spelled like it moves aside.
			const withCases: NamedSchema =
				named.schema.kind === 'enum'
					? {
							...named,
							schema: {
								...named.schema,
								cases: enumCases(named.schema.values, named.name),
							},
						}
					: named

			return {
				...withCases,
				...(requestName
					? {
							requestName,
						}
					: {}),
				...(reachedByRequest.has(named.name)
					? {
							reachedByRequest: true,
						}
					: {}),
				...(named.schema.kind === 'enum'
					? {
							labelNamespace: namespaces.get(named.name) ?? 'default',
						}
					: {}),
			}
		}),
		servers: servers
			.map((server) => (isRecord(server) ? server.url : undefined))
			.filter((url): url is string => typeof url === 'string'),
		tags,
		title,
		version: typeof info.version === 'string' ? info.version : '',
	}
}

/**
 * The derived type names share one namespace with the schemas: a request
 * shape, a tag's API or an operation's error-code enum named like a schema
 * (or like each other) is a build error naming both. The claims are the
 * model's `typeNameClaims`, the list `declaredTypeNames` checks again with a
 * plugin's facade.
 */
function reportDerivedNameCollisions(
	context: BuildContext,
	schemas: NamedSchema[],
	requestNames: Map<string, string>,
	tags: Tag[],
	operations: Operation[],
): void {
	const owners = new Map<string, string>()
	const withRequestNames = schemas.map((named) => {
		const requestName = requestNames.get(named.name)

		return requestName
			? {
					...named,
					requestName,
				}
			: named
	})

	for (const claim of typeNameClaims(
		withRequestNames,
		tags,
		operations,
		(name) => context.named.get(name)?.location ?? '#/components/schemas',
	)) {
		const previous = owners.get(claim.name)

		if (previous !== undefined) {
			report(
				context,
				typeNameCollision(previous, claim.owner, claim.name),
				claim.location,
			)
			continue
		}

		owners.set(claim.name, claim.owner)
	}
}

/** `A: { $ref: B }`, `B: { $ref: A }`: names that only point at each other define no type. */
function reportAliasCycles(context: BuildContext): void {
	const reported = new Set<string>()

	for (const [start, entry] of context.named) {
		const chain = [
			start,
		]
		let schema: Schema = entry.named.schema

		while (schema.kind === 'ref') {
			const next = schema.name

			if (chain.includes(next)) {
				const cycle = chain.slice(chain.indexOf(next))
				const key = [
					...cycle,
				]
					.sort(compareText)
					.join(',')

				if (!reported.has(key)) {
					reported.add(key)
					report(
						context,
						`The schemas ${[
							...cycle,
							next,
						].join(' → ')} only reference each other and define no type`,
						...cycle.map((name) => context.named.get(name)?.location ?? name),
					)
				}

				break
			}

			const target = context.named.get(next)

			if (!target) {
				break
			}

			chain.push(next)
			schema = target.named.schema
		}
	}
}

function buildTags(context: BuildContext, operations: Operation[]): Tag[] {
	const declared = new Map<string, string | undefined>()

	if (Array.isArray(context.root.tags)) {
		for (const tag of context.root.tags) {
			if (isRecord(tag) && typeof tag.name === 'string') {
				declared.set(
					tag.name,
					typeof tag.description === 'string' && tag.description !== ''
						? tag.description
						: undefined,
				)
			}
		}
	}

	const names = [
		...new Set(operations.map((operation) => operation.tag)),
	].sort(compareText)
	const owners = new Map<string, string>()
	const tags: Tag[] = []

	for (const name of names) {
		const identifier = camelCase(name)
		const owner = owners.get(identifier)

		if (identifier === '') {
			report(
				context,
				`The tag "${name}" has no letter or digit to name a namespace with`,
				'#/tags',
			)
			continue
		}

		if (owner !== undefined) {
			report(
				context,
				`The tags "${owner}" and "${name}" both become the namespace ${identifier}; rename one`,
				'#/tags',
			)
			continue
		}

		owners.set(identifier, name)

		const description = declared.get(name)

		tags.push({
			identifier,
			name,
			typeName: tagTypeName(identifier),
			...(description
				? {
						description,
					}
				: {}),
		})
	}

	return tags
}
