import type { HttpMethod } from '@/model/types.js'

/** Picks operations; within one selector, an operation matching any listed value is selected. */
export type OperationSelector = {
	/** Matches any of the operation's tags, not only the first. */
	tags?: string[]
	/** Matches the document's `operationId`, or `<method>_<path>` for an operation without one. */
	operationIds?: string[]
	/** A string matches the path exactly; a RegExp is tested against it. */
	paths?: (string | RegExp)[]
	methods?: HttpMethod[]
}

/**
 * Applied to the document before anything is named, so an operation left out
 * can neither collide nor keep a schema alive: a schema no remaining
 * operation reaches is dropped.
 */
export type Filter = {
	/** When it lists anything, only operations it selects remain. */
	include?: OperationSelector
	/** Operations it selects are removed, even when `include` selects them. */
	exclude?: OperationSelector
}

/** What the filter sees of one operation, straight from the document. */
export type FilterCandidate = {
	tags: string[]
	operationId: string
	path: string
	method: HttpMethod
}

function listsAnything(selector: OperationSelector | undefined): boolean {
	if (!selector) {
		return false
	}

	const lists = [
		selector.tags,
		selector.operationIds,
		selector.paths,
		selector.methods,
	]

	return lists.some((list) => (list?.length ?? 0) > 0)
}

function selects(
	selector: OperationSelector,
	candidate: FilterCandidate,
): boolean {
	const byTag = (selector.tags ?? []).some((tag) =>
		candidate.tags.includes(tag),
	)
	const byOperationId = (selector.operationIds ?? []).includes(
		candidate.operationId,
	)
	const byPath = (selector.paths ?? []).some((path) =>
		typeof path === 'string'
			? path === candidate.path
			: path.test(candidate.path),
	)
	const byMethod = (selector.methods ?? []).includes(candidate.method)

	return byTag || byOperationId || byPath || byMethod
}

/** Whether the operation stays in the model. */
export function keepsOperation(
	filter: Filter | undefined,
	candidate: FilterCandidate,
): boolean {
	if (!filter) {
		return true
	}

	const includeLists = listsAnything(filter.include)

	if (includeLists && filter.include) {
		const included = selects(filter.include, candidate)

		if (!included) {
			return false
		}
	}

	const excludeLists = listsAnything(filter.exclude)

	if (excludeLists && filter.exclude) {
		const excluded = selects(filter.exclude, candidate)

		return !excluded
	}

	return true
}
