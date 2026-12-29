import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { $RefParser, isUnsafeUrl } from '@apidevtools/json-schema-ref-parser'
import { parse as parseYaml } from 'yaml'

import { bundleExternal } from '@/input/bundle-external.js'

/** Where the OpenAPI document comes from. */
export type InputSource =
	| {
			/** A JSON or YAML file; relative paths resolve against the config's directory. */
			path: string
	  }
	| {
			url: string
			/** Sent with the document request and with every external `$ref` fetched over HTTP. */
			headers?: Record<string, string>
	  }
	| {
			/** A document already in memory; relative external `$ref`s resolve against the working directory. */
			document: Record<string, unknown>
	  }

export type OpenApiVersion = '3.0' | '3.1'

/** An OpenAPI document whose external `$ref`s are bundled in: every `$ref` left is internal (`#/...`). */
export type OpenApiDocument = Record<string, unknown> & {
	openapi: string
}

export type LoadedInput = {
	document: OpenApiDocument
	version: OpenApiVersion
	/** The file, the URL, or `the input object`: how errors name the document. */
	source: string
}

export type LoadInputOptions = {
	/** Relative paths, and the external `$ref`s of an in-memory document, resolve against it. */
	workingDirectory: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
	if (typeof value !== 'object' || value === null) {
		return false
	}

	const isArray = Array.isArray(value)

	return !isArray
}

function parseText(text: string, source: string): unknown {
	try {
		return JSON.parse(text)
	} catch {
		try {
			return parseYaml(text)
		} catch (error) {
			throw new Error(
				`${source} is neither JSON nor YAML: ${(error as Error).message}`,
			)
		}
	}
}

/** Refuses anything but OpenAPI 3.0 or 3.1, naming what it found instead. */
function assertOpenApi(
	value: unknown,
	source: string,
): {
	document: OpenApiDocument
	version: OpenApiVersion
} {
	const isDocument = isRecord(value)

	if (!isDocument) {
		throw new Error(`${source} is not an OpenAPI document: it is not an object`)
	}

	if ('swagger' in value) {
		throw new Error(
			`${source} is Swagger ${String(value.swagger)}; Molda reads OpenAPI 3.0 and 3.1, convert it first`,
		)
	}

	const declared = value.openapi

	if (typeof declared !== 'string') {
		throw new Error(
			`${source} is not an OpenAPI document: it has no "openapi" field`,
		)
	}

	const version = /^3\.(0|1)(\.|$)/.exec(declared)?.[1]

	if (!version) {
		throw new Error(
			`${source} declares OpenAPI ${declared}; Molda reads OpenAPI 3.0 and 3.1`,
		)
	}

	return {
		document: value as OpenApiDocument,
		version: version === '0' ? '3.0' : '3.1',
	}
}

async function readSource(
	input: InputSource,
	workingDirectory: string,
): Promise<{
	value: unknown
	/** What relative external `$ref`s resolve against: a file path or a URL. */
	base: string
	source: string
}> {
	if ('document' in input) {
		return {
			base: path.join(workingDirectory, 'openapi.json'),
			source: 'the input object',
			value: structuredClone(input.document),
		}
	}

	if ('url' in input) {
		let response: Response

		try {
			response = await fetch(input.url, {
				headers: input.headers ?? {},
			})
		} catch (error) {
			throw new Error(
				`Could not reach ${input.url}: ${(error as Error).message}`,
			)
		}

		if (!response.ok) {
			throw new Error(`${input.url} answered with status ${response.status}`)
		}

		return {
			base: input.url,
			source: input.url,
			value: parseText(await response.text(), input.url),
		}
	}

	const file = path.resolve(workingDirectory, input.path)
	let text: string

	try {
		text = await readFile(file, 'utf8')
	} catch (error) {
		throw new Error(`Could not read ${file}: ${(error as Error).message}`)
	}

	return {
		base: file,
		source: file,
		value: parseText(text, file),
	}
}

/**
 * Reads the document from a file, a URL or an object, checks it is OpenAPI
 * 3.0 or 3.1, and bundles every external `$ref` into it (an external schema
 * becomes a component). Internal `$ref`s stay as they are: the model builder
 * turns `#/components/schemas/*` into named references instead of copies.
 */
export async function loadInput(
	input: InputSource,
	options: LoadInputOptions,
): Promise<LoadedInput> {
	const isSource = isRecord(input)
	const hasKnownKey =
		isSource && ('path' in input || 'url' in input || 'document' in input)

	if (!hasKnownKey) {
		throw new Error(
			'input must be { path }, { url } or { document }: where the OpenAPI document comes from',
		)
	}

	const { base, source, value } = await readSource(
		input,
		options.workingDirectory,
	)
	const checked = assertOpenApi(value, source)
	const headers = 'url' in input ? (input.headers ?? {}) : {}
	// External refs to internal addresses (localhost, private ranges) are
	// refused, unless the config itself points at one: a document served by a
	// local API may then reference its siblings on the same server.
	const trustsInternalUrls = 'url' in input && isUnsafeUrl(input.url)
	let bundled: Record<string, unknown>

	try {
		const parser = new $RefParser()
		const refs = await parser.resolve(base, checked.document, {
			mutateInputSchema: false,
			resolve: {
				http: {
					headers,
					safeUrlResolver: !trustsInternalUrls,
				},
			},
		})

		bundled = bundleExternal(checked.document, base, refs)
	} catch (error) {
		throw new Error(
			`Could not resolve the $refs of ${source}: ${(error as Error).message}`,
		)
	}

	return {
		document: bundled as OpenApiDocument,
		source,
		version: checked.version,
	}
}
