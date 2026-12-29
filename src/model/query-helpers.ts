import type { MoldaDocument, Operation, Tag } from '@/model/types.js'

/**
 * What a generated server-state helper builds (ARCHITECTURE.md, "State
 * (phase 2)"): a `QueryRequest` for a read, an `InfiniteQueryRequest` for a
 * read with `x-pagination`, a `MutationRequest` for a write.
 */
export type QueryHelperKind = 'query' | 'infinite' | 'mutation'

/** One helper on a tag API, named and chosen here so both platforms write the same set. */
export type QueryHelper = {
	kind: QueryHelperKind
	/** `getConsoleRolesQuery`, `getConsoleRolesInfiniteQuery`, `postConsoleRolesMutation`. */
	name: string
	operation: Operation
	/** The key path the helper files its answers under: `[<tag identifier>, <operation name>]`, plus `infinite` for pages. */
	keyPath: string[]
	/** A mutation's default `invalidates`: the tag's prefix, `[[<tag identifier>]]`. */
	invalidates?: string[][]
	/** A mutation's parameter that overrides `invalidates`: `invalidates`, else `invalidatesKeys` when an operation parameter takes the name. */
	invalidatesParameter?: string
}

const SUFFIXES: Record<QueryHelperKind, string> = {
	infinite: 'InfiniteQuery',
	mutation: 'Mutation',
	query: 'Query',
}

/**
 * The helpers of one tag, in operation order: every GET with no body gets
 * `<operation>Query`, one with `pagination` also `<operation>InfiniteQuery`,
 * every other method `<operation>Mutation`. A GET sent with a body (and a
 * read sent as a POST, such as a search) has no key yet, so it gets no query
 * helper. A helper named like an operation or another helper of the tag is
 * an error naming both.
 */
export function queryHelpers(document: MoldaDocument, tag: Tag): QueryHelper[] {
	const operations = document.operations.filter(
		(operation) => operation.tag === tag.name,
	)
	const helpers: QueryHelper[] = []

	for (const operation of operations) {
		const keyPath = [
			tag.identifier,
			operation.name,
		]

		if (operation.method === 'get') {
			if (operation.body) {
				continue
			}

			helpers.push({
				keyPath,
				kind: 'query',
				name: `${operation.name}${SUFFIXES.query}`,
				operation,
			})

			if (operation.pagination) {
				helpers.push({
					keyPath: [
						...keyPath,
						'infinite',
					],
					kind: 'infinite',
					name: `${operation.name}${SUFFIXES.infinite}`,
					operation,
				})
			}

			continue
		}

		const taken = new Set(
			operation.parameters.map((parameter) => parameter.name),
		)

		helpers.push({
			invalidates: [
				[
					tag.identifier,
				],
			],
			invalidatesParameter: taken.has('invalidates')
				? 'invalidatesKeys'
				: 'invalidates',
			keyPath,
			kind: 'mutation',
			name: `${operation.name}${SUFFIXES.mutation}`,
			operation,
		})
	}

	const owners = new Map<string, string>(
		operations.map((operation) => [
			operation.name,
			`the operation ${operation.id}`,
		]),
	)

	for (const helper of helpers) {
		const owner = `the ${helper.kind} helper of ${helper.operation.id}`
		const previous = owners.get(helper.name)

		if (previous !== undefined) {
			throw new Error(
				`${previous} and ${owner} would both be ${tag.typeName}.${helper.name}; rename one operation`,
			)
		}

		owners.set(helper.name, owner)
	}

	return helpers
}
