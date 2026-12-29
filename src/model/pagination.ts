import type {
	NamedSchema,
	ObjectSchema,
	Operation,
	PaginationStep,
	Property,
	ResolvedPagination,
	Schema,
} from '@/model/types.js'

/** A schema followed through its references: the schema it ends at and the named schema that holds it. */
type Followed = {
	target: Schema
	owner: NamedSchema | undefined
}

function follow(
	schema: Schema,
	schemas: ReadonlyMap<string, NamedSchema>,
): Followed {
	let current = schema
	let owner: NamedSchema | undefined
	const visited = new Set<string>()

	while (current.kind === 'ref' && !visited.has(current.name)) {
		visited.add(current.name)
		owner = schemas.get(current.name)

		if (!owner) {
			break
		}

		current = owner.schema
	}

	return {
		owner,
		target: current,
	}
}

/** The named object `schema` leads to, with its properties. */
function namedObject(
	schema: Schema,
	schemas: ReadonlyMap<string, NamedSchema>,
):
	| {
			owner: NamedSchema
			object: ObjectSchema
	  }
	| undefined {
	const { owner, target } = follow(schema, schemas)

	return owner && target.kind === 'object'
		? {
				object: target,
				owner,
			}
		: undefined
}

function propertyOf(
	object: ObjectSchema,
	wireName: string,
): Property | undefined {
	return object.properties.find((property) => property.wireName === wireName)
}

/** Whether `schema` is plain text: a string with no format. */
function isPlainString(
	schema: Schema,
	schemas: ReadonlyMap<string, NamedSchema>,
): boolean {
	const { target } = follow(schema, schemas)

	return target.kind === 'string' && target.format === undefined
}

/**
 * Where the next cursor sits in a page: a property of the page named like
 * the cursor, else such a property inside one of the page's properties (an
 * object, or the one variant of a union that carries it), the first in
 * property order. The nestjs contract writes it under `meta`, as the cursor
 * variant of a page-or-cursor union.
 */
function nextCursorPath(
	page: {
		owner: NamedSchema
		object: ObjectSchema
	},
	cursor: string,
	schemas: ReadonlyMap<string, NamedSchema>,
): PaginationStep[] | undefined {
	const own = propertyOf(page.object, cursor)

	if (own) {
		return [
			{
				kind: 'property',
				schema: page.owner.name,
				wireName: own.wireName,
			},
		]
	}

	for (const property of page.object.properties) {
		const step: PaginationStep = {
			kind: 'property',
			schema: page.owner.name,
			wireName: property.wireName,
		}
		const inner = namedObject(property.schema, schemas)

		if (inner && propertyOf(inner.object, cursor)) {
			return [
				step,
				{
					kind: 'property',
					schema: inner.owner.name,
					wireName: cursor,
				},
			]
		}

		const { owner, target } = follow(property.schema, schemas)

		if (!owner || target.kind !== 'union') {
			continue
		}

		const carriers = target.variants.flatMap((variant) => {
			const object = namedObject(variant.schema, schemas)

			return object && propertyOf(object.object, cursor)
				? [
						{
							object,
							variant,
						},
					]
				: []
		})

		if (carriers.length === 1) {
			const [carrier] = carriers

			return [
				step,
				{
					kind: 'variant',
					schema: owner.name,
					variant: carrier!.variant.name,
				},
				{
					kind: 'property',
					schema: carrier!.object.owner.name,
					wireName: cursor,
				},
			]
		}
	}

	return undefined
}

/**
 * How a client walks an operation's `x-pagination`, or why it cannot: the
 * query parameter the cursor is sent in, the page property holding the
 * items, and where the next cursor sits. Both platforms read these steps, so
 * their infinite queries follow the same path.
 */
export function resolvePagination(
	operation: Pick<Operation, 'parameters' | 'success' | 'pagination'>,
	schemas: ReadonlyMap<string, NamedSchema>,
): ResolvedPagination | string {
	const pagination = operation.pagination!
	const parameter = operation.parameters.find(
		(candidate) =>
			candidate.location === 'query' &&
			candidate.wireName === pagination.cursor,
	)

	if (!parameter || parameter.required) {
		return `x-pagination sends the cursor as the optional query parameter ${pagination.cursor}, which the operation does not take`
	}

	if (!isPlainString(parameter.schema, schemas)) {
		return `x-pagination's cursor parameter ${pagination.cursor} must be a string with no format`
	}

	const body = operation.success?.schema
	const page = body ? namedObject(body, schemas) : undefined

	// A page that may be `null` has no items and no cursor to walk.
	if (!page || body?.nullable === true || page.owner.schema.nullable === true) {
		return 'x-pagination needs a success body that is an object, never null'
	}

	const items = propertyOf(page.object, pagination.items)

	if (!items || follow(items.schema, schemas).target.kind !== 'array') {
		return `x-pagination's items ${pagination.items} must be a list property of the success body`
	}

	const nextCursor = nextCursorPath(page, pagination.cursor, schemas)

	if (!nextCursor) {
		return `x-pagination's cursor ${pagination.cursor} is not a property of the success body, nor of one of its properties`
	}

	const last = nextCursor.at(-1)!
	const holder = last.kind === 'property' ? schemas.get(last.schema) : undefined
	const cursorProperty =
		holder?.schema.kind === 'object'
			? propertyOf(holder.schema, pagination.cursor)
			: undefined

	if (!cursorProperty || !isPlainString(cursorProperty.schema, schemas)) {
		return `x-pagination's cursor ${pagination.cursor} must be a string with no format in the success body`
	}

	return {
		cursorParameter: parameter.name,
		itemsPath: [
			{
				kind: 'property',
				schema: page.owner.name,
				wireName: items.wireName,
			},
		],
		nextCursorPath: nextCursor,
	}
}
