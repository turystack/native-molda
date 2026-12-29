import path from 'node:path'

import type { $Refs } from '@apidevtools/json-schema-ref-parser'

/**
 * Where a value sits, which decides what an external `$ref` there becomes:
 * a schema is hoisted into `#/components/schemas` so it keeps one name;
 * anything else (a parameter, a response) is copied in place.
 */
type Position = 'schema' | 'schemaMap' | 'schemaList' | 'data' | 'other'

type BundleState = {
	refs: $Refs
	mainFile: string
	/** Absolute reference → the component name it was hoisted as. */
	names: Map<string, string>
	/** Component name → the absolute reference that owns it. */
	owners: Map<string, string>
	hoisted: Record<string, unknown>
	/** Absolute references being copied in place, to stop a cycle among them. */
	copying: string[]
}

const SCHEMA_CHILD_KEYS = new Set([
	'items',
	'additionalProperties',
	'not',
	'contains',
	'if',
	'then',
	'else',
	'propertyNames',
	'unevaluatedProperties',
	'unevaluatedItems',
	'additionalItems',
])

const SCHEMA_MAP_KEYS = new Set([
	'properties',
	'patternProperties',
	'$defs',
	'definitions',
	'dependentSchemas',
])

const SCHEMA_LIST_KEYS = new Set([
	'allOf',
	'oneOf',
	'anyOf',
	'prefixItems',
])

function isRecord(value: unknown): value is Record<string, unknown> {
	if (typeof value !== 'object' || value === null) {
		return false
	}

	const isArray = Array.isArray(value)

	return !isArray
}

function isUrl(value: string): boolean {
	return /^https?:\/\//i.test(value)
}

function childPosition(position: Position, key: string): Position {
	if (position === 'schemaMap') {
		return 'schema'
	}

	if (position === 'schema') {
		if (SCHEMA_CHILD_KEYS.has(key)) {
			return 'schema'
		}

		if (SCHEMA_MAP_KEYS.has(key)) {
			return 'schemaMap'
		}

		return SCHEMA_LIST_KEYS.has(key) ? 'schemaList' : 'data'
	}

	if (key === 'schema') {
		return 'schema'
	}

	return key === 'schemas' ? 'schemaMap' : 'other'
}

/** `./shared.yaml#/Pet` from `/specs/api.yaml` → `/specs/shared.yaml#/Pet`. */
function absoluteReference(reference: string, file: string): string {
	const hashIndex = reference.indexOf('#')
	const filePart = hashIndex === -1 ? reference : reference.slice(0, hashIndex)
	const fragment = hashIndex === -1 ? '' : reference.slice(hashIndex)

	// `./x.yaml`, `./x.yaml#` and `./x.yaml#/` all mean the whole file.
	const normalizedFragment =
		fragment === '#' || fragment === '#/' ? '' : fragment

	if (filePart === '') {
		return `${file}${normalizedFragment}`
	}

	if (isUrl(filePart) || isUrl(file)) {
		return `${new URL(filePart, file).href}${normalizedFragment}`
	}

	return `${path.resolve(path.dirname(file), decodeURI(filePart))}${normalizedFragment}`
}

function splitReference(reference: string): {
	file: string
	fragment: string
} {
	const hashIndex = reference.indexOf('#')

	return hashIndex === -1
		? {
				file: reference,
				fragment: '',
			}
		: {
				file: reference.slice(0, hashIndex),
				fragment: reference.slice(hashIndex + 1),
			}
}

/** `…/shared.yaml#/Attachment` → `Attachment`; `…/money.yaml` → `money`. */
function componentNameFor(reference: string): string {
	const { file, fragment } = splitReference(reference)
	const tokens = fragment.split('/').filter(Boolean)
	const last = tokens.at(-1)

	if (last !== undefined) {
		return last.replaceAll('~1', '/').replaceAll('~0', '~')
	}

	const base = isUrl(file) ? new URL(file).pathname : file

	return path.basename(base).replace(/\.(ya?ml|json)$/i, '')
}

function readReference(state: BundleState, reference: string): unknown {
	try {
		return structuredClone(state.refs.get(reference))
	} catch (error) {
		throw new Error(
			`Could not resolve the $ref ${reference}: ${(error as Error).message}`,
		)
	}
}

function hoist(state: BundleState, reference: string): string {
	const known = state.names.get(reference)

	if (known !== undefined) {
		return known
	}

	const name = componentNameFor(reference)
	const owner = state.owners.get(name)

	if (owner !== undefined) {
		throw new Error(
			`The schemas ${owner} and ${reference} would both become #/components/schemas/${name}; rename one of them`,
		)
	}

	state.names.set(reference, name)
	state.owners.set(name, reference)

	const target = readReference(state, reference)
	const { file } = splitReference(reference)

	state.hoisted[name] = walk(state, target, file, 'schema')

	return name
}

function walkReference(
	state: BundleState,
	value: Record<string, unknown> & {
		$ref: string
	},
	file: string,
	position: Position,
): unknown {
	const reference = value.$ref
	const isInternalToMain = reference.startsWith('#') && file === state.mainFile

	if (isInternalToMain) {
		return value
	}

	const absolute = absoluteReference(reference, file)
	const target = splitReference(absolute)

	// A file that points back into the main document needs no copy.
	if (target.file === state.mainFile) {
		return {
			...value,
			$ref: `#${target.fragment}`,
		}
	}

	if (position === 'schema') {
		const name = hoist(state, absolute)
		const { $ref: _, ...siblings } = value

		return {
			...siblings,
			$ref: `#/components/schemas/${name.replaceAll('~', '~0').replaceAll('/', '~1')}`,
		}
	}

	const cycle = state.copying.includes(absolute)

	if (cycle) {
		throw new Error(`The $ref ${absolute} refers back to itself`)
	}

	state.copying.push(absolute)

	const copied = walk(
		state,
		readReference(state, absolute),
		target.file,
		position,
	)

	state.copying.pop()

	return copied
}

function walk(
	state: BundleState,
	value: unknown,
	file: string,
	position: Position,
): unknown {
	if (position === 'data') {
		return value
	}

	if (Array.isArray(value)) {
		const itemPosition = position === 'schemaList' ? 'schema' : position

		return value.map((item) => walk(state, item, file, itemPosition))
	}

	if (!isRecord(value)) {
		return value
	}

	if (typeof value.$ref === 'string') {
		return walkReference(
			state,
			value as Record<string, unknown> & {
				$ref: string
			},
			file,
			position,
		)
	}

	return Object.fromEntries(
		Object.entries(value).map(([key, child]) => [
			key,
			position === 'schema' && key === 'discriminator'
				? walkDiscriminator(state, child, file)
				: walk(state, child, file, childPosition(position, key)),
		]),
	)
}

/** A discriminator's mapping values are `$ref`s too: an external one is hoisted like a schema. */
function walkDiscriminator(
	state: BundleState,
	value: unknown,
	file: string,
): unknown {
	if (!isRecord(value) || !isRecord(value.mapping)) {
		return value
	}

	const mapping = Object.fromEntries(
		Object.entries(value.mapping).map(([key, target]) => {
			// A bare name (`Dog`) names a component of the main document.
			const isBareName =
				typeof target !== 'string' || !/[#/]|\.(ya?ml|json)$/i.test(target)

			if (isBareName) {
				return [
					key,
					target,
				]
			}

			const rewritten = walkReference(
				state,
				{
					$ref: target as string,
				},
				file,
				'schema',
			) as {
				$ref: string
			}

			return [
				key,
				rewritten.$ref,
			]
		}),
	)

	return {
		...value,
		mapping,
	}
}

/**
 * Replaces every external `$ref` so the document stands alone. An external
 * schema becomes a component named after the last token of its pointer (or
 * its file), referenced from every place that used it; any other external
 * object is copied where it is used. Internal `$ref`s are left for the model
 * builder.
 */
export function bundleExternal(
	document: Record<string, unknown>,
	mainFile: string,
	refs: $Refs,
): Record<string, unknown> {
	const state: BundleState = {
		copying: [],
		hoisted: {},
		mainFile,
		names: new Map(),
		owners: new Map(),
		refs,
	}
	const components = isRecord(document.components) ? document.components : {}
	const existing = isRecord(components.schemas) ? components.schemas : {}

	// `components.schemas.Address: { $ref: ./address.yaml }` names the external
	// schema itself: it is copied into that component, and every other
	// reference to the file points at the component.
	const aliases = new Map<string, string>()

	const aliasSiblings = new Map<string, Record<string, unknown>>()

	for (const [name, value] of Object.entries(existing)) {
		state.owners.set(name, `${mainFile}#/components/schemas/${name}`)

		const reference = isRecord(value) ? value.$ref : undefined

		if (typeof reference !== 'string' || reference.startsWith('#')) {
			continue
		}

		const absolute = absoluteReference(reference, mainFile)
		const known = state.names.has(absolute)

		if (!known) {
			const { $ref: _, ...siblings } = value as Record<string, unknown>

			state.names.set(absolute, name)
			aliases.set(name, absolute)
			aliasSiblings.set(name, siblings)
		}
	}

	const walked = walk(state, document, mainFile, 'other') as Record<
		string,
		unknown
	>

	for (const [name, absolute] of aliases) {
		const copied = walk(
			state,
			readReference(state, absolute),
			splitReference(absolute).file,
			'schema',
		)

		// The alias's own `description` (and other siblings) win over the file's.
		state.hoisted[name] = isRecord(copied)
			? {
					...copied,
					...aliasSiblings.get(name),
				}
			: copied
	}

	if (Object.keys(state.hoisted).length === 0) {
		return walked
	}

	const walkedComponents = isRecord(walked.components) ? walked.components : {}
	const walkedSchemas = isRecord(walkedComponents.schemas)
		? walkedComponents.schemas
		: {}

	return {
		...walked,
		components: {
			...walkedComponents,
			schemas: {
				...walkedSchemas,
				...state.hoisted,
			},
		},
	}
}
