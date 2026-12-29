#!/usr/bin/env node
// The parity gate: iOS and Android must come out with the same names. It generates every fixture
// of e2e/fixtures.mjs (the shared ones and each platform's own) for BOTH platforms, reads the
// public surface back out of the generated Swift and Kotlin source, normalises it and asserts that
// the two are equal:
//
// - every declared type by name, and its kind (object, enum, union, alias); per alias its target type;
// - per object: its properties in order, each as [name, wire name, type];
// - per enum: its cases in order, each as [case name, raw value];
// - per union: its case names in order, each case's payload type, and the discriminator values each
//   case is read for;
// - the facade: its name and its tag properties;
// - per tag API: its methods in order, each with its parameters in order as [name, type], its return
//   type and the success statuses it passes to the client;
// - per tag API: its server-state helpers (the query plugins) in order, each with its kind (query,
//   infinite, mutation), its parameters as [name, type], its return type, the key path and the
//   parameter wire names its `QueryKey` is built from, and a mutation's default `invalidates`;
// - per method: the names of its timeout and progress arguments, which only an operation that
//   moves a file (the model's `transfersFile`) takes (`timeoutParameterName`, `progressParameterName`);
// - per enum: each case's i18n label key (`<namespace>.enums.<Type>.<case>`, the model's
//   `enumLabels`) and, with `nativeUI` on, its native-ui options as [id, label key, case];
// - with `nativeI18n` on, the words through native-i18n: every enum whose values and options
//   get `label` (`OrderStatus`, `option:OrderStatus`) and `ValidationIssue.message`;
// - what is deprecated: every type, property, method and helper the document marks, by name
//   (`type:Order`, `property:Order.legacyReference`, `method:OrderApi.updateOrder`,
//   `helper:OrderApi.updateOrderMutation`), never a stub the platform marks unusable.
//
// The Swift surface is first held against the model itself (every name it owns: types, properties
// with their wire names, cases with their values, tag APIs, method names, the facade), so the
// extractors cannot pass by reading nothing on both sides.
//
// Normalising removes only what the platforms spell differently, never a name the model owns:
// Swift backticks and Kotlin backticks go; Kotlin's PascalCase enum and union cases get their
// first letter in lowercase (`Available` → `available`); a type is written one way for both
// (`[Pet]` and `List<Pet>` are `List<Pet>`, `[String: Int64]` and `Map<String, Long>` are
// `Map<String, Int64>`, `Int64` and `Long` are `Int64`, `Decimal` and `BigDecimal` are `Decimal`,
// `CalendarDate` and `LocalDate` are `Date`, `Date` and `Instant` are `DateTime`, `Data` and
// `ByteArray` are `Bytes`, `JSONValue` and `JsonElement` are `Json`; `Field<T>` and an optional
// `T?` keep their shape; a serializer annotation, a package or module prefix and a default value
// go) and a typealias is read through, since Kotlin writes the aliased type where Swift writes the
// alias. A Swift parameter is read by its argument label, the name a caller writes.
//
//     node e2e/parity/run.mjs            # generate, extract, compare
//
// Each fixture's surfaces land in e2e/parity/.work/<module>/{swift,kotlin}.surface.json; a
// difference is printed as one line per path and fails the gate.
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { createJiti } from 'jiti'

import { FIXTURES } from '../fixtures.mjs'

const HERE = import.meta.dirname
const ROOT = path.resolve(HERE, '../..')
const WORK = path.join(HERE, '.work')

const jiti = createJiti(import.meta.url, {
	alias: {
		'@': path.join(ROOT, 'src'),
	},
})
const { generate } = await jiti.import(path.join(ROOT, 'src/generate.ts'))
const { pluginSwift } = await jiti.import(path.join(ROOT, 'src/plugins/swift/index.ts'))
const { pluginKotlin } = await jiti.import(path.join(ROOT, 'src/plugins/kotlin/index.ts'))
const { queryHelpers } = await jiti.import(path.join(ROOT, 'src/model/query-helpers.ts'))
const { enumLabels } = await jiti.import(path.join(ROOT, 'src/model/labels.ts'))
const { progressParameterName, timeoutParameterName, transfersFile } = await jiti.import(path.join(ROOT, 'src/model/transfer.ts'))

const silent = {
	info: () => {},
	warn: () => {},
}

/** Every file under `directory` whose name ends with `extension`, sorted. */
async function filesIn(directory, extension) {
	const found = []

	for (const entry of await readdir(directory, {
		recursive: true,
		withFileTypes: true,
	})) {
		if (entry.isFile() && entry.name.endsWith(extension)) {
			found.push(path.join(entry.parentPath, entry.name))
		}
	}

	return found.sort()
}

function lowerFirst(name) {
	return name.charAt(0).toLowerCase() + name.slice(1)
}

function unescape(name) {
	return name.replaceAll('`', '')
}

/** Splits `text` at the commas that sit outside brackets: `a: [String: Int], b` → two parts. */
function splitTopLevel(text) {
	const parts = []
	let depth = 0
	let current = ''

	for (const character of text) {
		if ('[<('.includes(character)) depth += 1
		if (']>)'.includes(character)) depth -= 1

		if (character === ',' && depth === 0) {
			parts.push(current)
			current = ''
		} else {
			current += character
		}
	}

	if (current.trim() !== '') parts.push(current)

	return parts.map((part) => part.trim()).filter((part) => part !== '')
}

// MARK: Types written one way

const SWIFT_SCALARS = {
	Bool: 'Boolean',
	CalendarDate: 'Date',
	Data: 'Bytes',
	Date: 'DateTime',
	Decimal: 'Decimal',
	Double: 'Double',
	Float: 'Float',
	Int: 'Int64',
	Int32: 'Int32',
	Int64: 'Int64',
	JSONValue: 'Json',
	String: 'String',
	UUID: 'UUID',
	Void: 'Unit',
}

const KOTLIN_SCALARS = {
	BigDecimal: 'Decimal',
	Boolean: 'Boolean',
	ByteArray: 'Bytes',
	Double: 'Double',
	Float: 'Float',
	Instant: 'DateTime',
	Int: 'Int32',
	JsonElement: 'Json',
	JsonObject: 'Map<String, Json>',
	LocalDate: 'Date',
	Long: 'Int64',
	String: 'String',
	UUID: 'UUID',
	Unit: 'Unit',
}

/** A Swift type as the gate writes it: `[Pet]?` → `List<Pet>?`; aliases read through. */
function swiftType(text, aliases, seen = new Set()) {
	let type = text.trim()

	if (type.endsWith('?')) {
		return `${swiftType(type.slice(0, -1), aliases, seen)}?`
	}

	if (type.startsWith('[') && type.endsWith(']')) {
		const inner = type.slice(1, -1)
		const parts = splitTopLevel(inner.replace(/:(?![^[]*\])/, ','))

		return parts.length === 2
			? `Map<${swiftType(parts[0], aliases, seen)}, ${swiftType(parts[1], aliases, seen)}>`
			: `List<${swiftType(inner, aliases, seen)}>`
	}

	const generic = /^(\w+)<(.*)>$/.exec(type)

	if (generic) {
		const parts = splitTopLevel(generic[2]).map((part) => swiftType(part, aliases, seen))

		return `${generic[1]}<${parts.join(', ')}>`
	}

	// `Foundation.Date`: a builtin the module shadows with a type of its own; never a local alias.
	if (type.includes('.')) {
		const builtin = type.slice(type.lastIndexOf('.') + 1)

		return SWIFT_SCALARS[builtin] ?? builtin
	}

	if (aliases.has(type) && !seen.has(type)) {
		return swiftType(aliases.get(type), aliases, new Set([...seen, type]))
	}

	return SWIFT_SCALARS[type] ?? type
}

/**
 * A Kotlin type as the gate writes it: `List<@Serializable(with = X::class) Instant>` →
 * `List<DateTime>`. A name qualified with the generated package is a local type; any other
 * qualified name (`kotlin.String`, written so when a schema shadows it) is a builtin.
 */
function kotlinType(text, aliases, seen = new Set(), packageName = aliases.packageName) {
	let type = text.replaceAll(/@[\w.]+\(with = [\w.]+::class\)\s*/g, '').trim()

	if (type.endsWith('?')) {
		const inner = kotlinType(type.slice(0, -1), aliases, seen, packageName)

		return inner.endsWith('?') ? inner : `${inner}?`
	}

	const generic = /^([\w.]+)<(.*)>$/.exec(type)

	if (generic) {
		const name = generic[1].slice(generic[1].lastIndexOf('.') + 1)
		const parts = splitTopLevel(generic[2]).map((part) => kotlinType(part, aliases, seen, packageName))

		return `${name}<${parts.join(', ')}>`
	}

	if (type.includes('.')) {
		const simple = type.slice(type.lastIndexOf('.') + 1)

		if (type !== `${packageName}.${simple}`) {
			return KOTLIN_SCALARS[simple] ?? simple
		}

		type = simple
	}

	if (aliases.has(type) && !seen.has(type)) {
		return kotlinType(aliases.get(type), aliases, new Set([...seen, type]), packageName)
	}

	return KOTLIN_SCALARS[type] ?? type
}

/**
 * `note: Field<String> = .absent` → `[note, Field<String>]`: the argument label (`protocol` of `protocol
 * protocolValue: String?`, what a caller writes) and the type, its default left out.
 */
function swiftParameter(parameter, aliases) {
	const colon = parameter.indexOf(':')

	return [unescape(parameter.slice(0, colon).trim().split(/\s/)[0]), swiftType(withoutDefault(parameter.slice(colon + 1)), aliases)]
}

/** `nextCursor: Field<String> = Field.Absent` → `[nextCursor, Field<String>]`. */
function kotlinParameter(parameter, aliases) {
	const colon = parameter.indexOf(':')

	return [unescape(parameter.slice(0, colon).trim()), kotlinType(withoutDefault(parameter.slice(colon + 1)), aliases)]
}

/**
 * A declared type without what follows it: `Int64 = 1`, `Long = 1L,` and `Field<@Serializable(with = X::class) T> =
 * Field.Absent,` → the type alone. A ` = ` inside an annotation's parentheses is not the default.
 */
function withoutDefault(text) {
	const type = text.trim().replace(/,$/, '')
	let depth = 0

	for (let index = 0; index < type.length; index += 1) {
		if ('[<('.includes(type[index])) depth += 1
		if (']>)'.includes(type[index])) depth -= 1
		if (depth === 0 && type.startsWith(' = ', index)) return type.slice(0, index)
	}

	return type
}

// MARK: Query helpers

/** A helper's kind from its return type: `QueryRequest<…>`, `InfiniteQueryRequest<…>`, `MutationRequest<…>`. */
function helperKind(returns) {
	if (returns.startsWith('InfiniteQueryRequest<')) return 'infinite'
	if (returns.startsWith('MutationRequest<')) return 'mutation'
	if (returns.startsWith('QueryRequest<')) return 'query'

	return `unknown ${returns}`
}

/** `QueryKey("role")`, `QueryKey(["role", "listRoles"], …)`, `QueryKey(listOf("role", "listRoles"), …)` → their path segments. */
function keyPaths(text) {
	return [...text.matchAll(/QueryKey\((?:\[|listOf\()?((?:"(?:[^"\\]|\\.)*"(?:, )?)*)/g)].map((match) =>
		[...match[1].matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((segment) => JSON.parse(`"${segment[1]}"`)),
	)
}

/**
 * The key a helper's body builds: its path and the wire names of its parameters, in order
 * (`["limit": limit]` on Swift, `mapOf("limit" to limit)` on Kotlin); `none` for a mutation.
 */
function helperKey(body, kind) {
	if (kind === 'mutation') return 'none'

	const start = body.indexOf('QueryKey(')

	if (start === -1) return 'missing'

	const text = balanced(body, start + 'QueryKey'.length)

	return {
		parameters: [...text.matchAll(/"((?:[^"\\]|\\.)*)"(?::| to) /g)].map((match) => JSON.parse(`"${match[1]}"`)),
		path: keyPaths(`QueryKey${text}`)[0] ?? [],
	}
}

/** The text of the parenthesised group that opens at `open` (`(` at that index), parentheses included. */
function balanced(text, open) {
	let depth = 0

	for (let index = open; index < text.length; index += 1) {
		if (text[index] === '(') depth += 1
		if (text[index] === ')') depth -= 1
		if (depth === 0) return text.slice(open, index + 1)
	}

	return text.slice(open)
}

/** One helper as the gate compares it; `invalidates` is a mutation's default prefixes, else `none`. */
function helperOf(name, parameters, returns, body, parameter, type) {
	const kind = helperKind(returns)
	const invalidates = parameters.find((entry) => /^\s*`?invalidates(Keys)?`?\s*:/.test(entry))

	return {
		invalidates: kind === 'mutation' ? (invalidates ? keyPaths(invalidates.slice(invalidates.indexOf('='))) : 'missing') : 'none',
		key: helperKey(body, kind),
		kind,
		name: unescape(name),
		parameters: parameters.map((entry) => parameter(entry)),
		returns: type(returns),
	}
}

// MARK: Swift

/** The body of the declaration that opens at `start`: up to the `}` at its own indentation. */
function blockAt(lines, start) {
	const indent = /^ */.exec(lines[start])[0]
	const body = []

	for (let index = start + 1; index < lines.length; index += 1) {
		if (lines[index] === `${indent}}`) break
		body.push(lines[index])
	}

	return body
}

/** A Swift literal back to its text: `"a\"b"` → `a"b`, `-1` → `-1`. */
function swiftLiteral(text) {
	return text.startsWith('"') ? JSON.parse(text.replaceAll(/\\u\{([0-9a-f]+)\}/g, (_, hex) => `\\u${hex.padStart(4, '0')}`)) : text
}

async function swiftSurface(directory) {
	const sources = await Promise.all(
		(await filesIn(directory, '.swift')).map((file) => readFile(file, 'utf8')),
	)
	const aliases = new Map()

	for (const source of sources) {
		for (const match of source.matchAll(/^public typealias (\w+) = (.+)$/gm)) {
			aliases.set(match[1], match[2])
		}
	}

	const surface = {
		apis: {},
		deprecated: [],
		facade: undefined,
		helpers: {},
		types: {},
		words: [],
	}
	const options = new Map()
	const deprecated = new Set()
	const words = new Set()

	for (const source of sources) {
		// The native-i18n plugin's `extension OrderStatus { public var label: String { … } }`, its
		// `extension EnumOption where Value == OrderStatus { public var label … }` and
		// `extension ValidationIssue { public var message: String { … } }`.
		for (const extension of source.matchAll(/^extension (\w+) \{\n(?: {4}\/\/\/.*\n)* {4}public var label: String \{ .* \}\n\}$/gm)) {
			words.add(extension[1])
		}

		for (const extension of source.matchAll(/^extension [\w.]*EnumOption where Value == (\w+) \{\n(?: {4}\/\/\/.*\n)* {4}public var label: String \{ .* \}\n\}$/gm)) {
			words.add(`option:${extension[1]}`)
		}

		if (/^extension [\w.]*ValidationIssue \{\n(?: {4}\/\/\/.*\n)* {4}public var message: String \{ .* \}\n\}$/m.test(source)) {
			words.add('ValidationIssue.message')
		}

		// The native-ui plugin's `extension OrderStatus: EnumOptions { public static let options = [EnumOption(…), …] }`.
		for (const extension of source.matchAll(/^extension (\w+): [\w.]*EnumOptions \{\n([\s\S]*?)\n\}$/gm)) {
			options.set(
				extension[1],
				[...extension[2].matchAll(/EnumOption\(id: (".*?"), labelKey: (".*?"), value: \.([`\w]+)\),$/gm)].map((match) => [
					swiftLiteral(match[1]),
					swiftLiteral(match[2]),
					unescape(match[3]),
				]),
			)
		}

		// The query plugin's `extension RoleApi { public func …Query(…) -> QueryRequest<…> { … } }`.
		for (const extension of source.matchAll(/^extension (\w+) \{\n([\s\S]*?)\n\}$/gm)) {
			const body = extension[2]
			const functions = [...body.matchAll(/^ {4}public func ([`\w]+)\((.*)\) -> (.+) \{$/gm)]

			// The native-i18n plugin's words, read above: not a tag API's helpers.
			if (functions.length === 0 && /^ {4}public var (label|message): String \{/m.test(body)) continue

			surface.helpers[extension[1]] = functions.map((match, position) => {
				const own = body.slice(match.index + match[0].length, functions[position + 1]?.index ?? body.length)
				const before = body.slice(0, match.index).trimEnd().split('\n').at(-1) ?? ''

				if (before.trim() === '@available(*, deprecated)') deprecated.add(`helper:${extension[1]}.${unescape(match[1])}`)

				return helperOf(
					match[1],
					splitTopLevel(match[2]),
					match[3],
					own,
					(parameter) => swiftParameter(parameter, aliases),
					(type) => swiftType(type, aliases),
				)
			})
		}

		const lines = source.split('\n')

		lines.forEach((line, index) => {
			// Top level only: a type nested in another (`OrderApi.CreateOrderErrorCode`) is not where
			// Kotlin declares it, so the model check reports it missing.
			const declaration = /^()public (struct|enum|typealias) (\w+)(.*)$/.exec(line)

			if (!declaration) return

			const [, , keyword, name, rest] = declaration

			if (lines[index - 1] === '@available(*, deprecated)') deprecated.add(`type:${name}`)

			if (keyword === 'typealias') {
				surface.types[name] = {
					kind: 'alias',
					target: swiftType(aliases.get(name), aliases),
				}
				return
			}

			const body = blockAt(lines, index)
			const text = body.join('\n')

			if (keyword === 'struct' && text.includes('public static let servers')) {
				surface.facade = {
					name,
					tags: [...text.matchAll(/^ {4}public let ([`\w]+): \w+$/gm)].map((match) => unescape(match[1])),
				}
				return
			}

			if (keyword === 'struct' && text.includes('public let client: ')) {
				for (const match of text.matchAll(/^ {4}@available\(\*, deprecated\)\n {4}public func ([`\w]+)\(/gm)) {
					deprecated.add(`method:${name}.${unescape(match[1])}`)
				}

				surface.apis[name] = [...text.matchAll(/^ {4}public func ([`\w]+)\((.*)\) async throws\([\w.]+\)(?: -> (.+))? \{$/gm)].map(
					(match) => {
						// The method's own body: up to the next method.
						const rest = text.slice(match.index + match[0].length)
						const own = rest.slice(0, rest.search(/\n {4}public func |$/))

						return {
							name: unescape(match[1]),
							parameters: splitTopLevel(match[2]).map((parameter) => swiftParameter(parameter, aliases)),
							returns: swiftType(match[3] ?? 'Void', aliases),
							success: /success: \[([\d, ]*)\]/.exec(own)?.[1].split(',').map((status) => status.trim()).filter(Boolean).map(Number) ?? 'none',
						}
					},
				)
				return
			}

			if (keyword === 'struct') {
				for (const match of text.matchAll(/^ {4}@available\(\*, deprecated\)\n {4}public var ([`\w]+):/gm)) {
					deprecated.add(`property:${name}.${unescape(match[1])}`)
				}

				const keys = /^ {4}private enum CodingKeys: [\w.]+, [\w.]+ \{\n([\s\S]*?)\n {4}\}/m.exec(text)
				// `public var note: Field<String>`, or `public var legacy: String? {` for a deprecated one.
				const propertyTypes = new Map(
					[...text.matchAll(/^ {4}public var ([`\w]+): (.+?)(?: \{)?$/gm)].map((match) => [unescape(match[1]), swiftType(match[2], aliases)]),
				)

				surface.types[name] = {
					kind: 'object',
					properties: keys
						? [...keys[1].matchAll(/^ {8}case ([`\w]+)(?: = (".*"))?$/gm)].map((match) => [
								unescape(match[1]),
								match[2] ? JSON.parse(match[2]) : unescape(match[1]),
								propertyTypes.get(unescape(match[1])) ?? 'missing',
							])
						: [],
				}
				return
			}

			const inner = `${/^ */.exec(line)[0]}    `

			if (rest.includes('OpenEnum')) {
				const cases = []

				for (const caseLine of body) {
					const match = new RegExp(`^${inner}case ([\`\\w]+)$`).exec(caseLine)

					if (match) cases.push(unescape(match[1]))
				}

				// Each switch read on its own: `rawValue`'s cases, then `labelKey`'s.
				const member = (property) =>
					new Map(
						[...(new RegExp(`^ *public var ${property}: [\\w.]+ \\{\\n([\\s\\S]*?)\\n *\\}\\n *\\}$`, 'm').exec(text)?.[1] ?? '').matchAll(/^ *case \.([`\w]+): (.+)$/gm)].map(
							(match) => [unescape(match[1]), match[2].startsWith('"') || /^-?\d/.test(match[2]) ? swiftLiteral(match[2]) : match[2]],
						),
					)
				const raws = member('rawValue')
				const labelKeys = member('labelKey')

				surface.types[name] = {
					cases: cases.map((caseName) => [caseName, String(raws.get(caseName))]),
					kind: 'enum',
					labelKeys: cases.map((caseName) => [caseName, labelKeys.get(caseName) ?? 'missing']),
				}
				return
			}

			const discriminator = Object.fromEntries(
				[...text.matchAll(/^ *case ((?:"[^"]*"(?:, )?)+): self = \.([`\w]+)\(/gm)].map((match) => [
					unescape(match[2]),
					[...match[1].matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((value) => JSON.parse(`"${value[1]}"`)),
				]),
			)

			const caseTypes = Object.fromEntries(
				body
					.map((caseLine) => new RegExp(`^${inner}case ([\`\\w]+)\\((.+)\\)$`).exec(caseLine))
					.filter((match) => match !== null && match[1] !== 'unknown')
					.map((match) => [unescape(match[1]), swiftType(match[2], aliases)]),
			)

			surface.types[name] = {
				cases: Object.keys(caseTypes),
				caseTypes,
				discriminator,
				kind: 'union',
			}
		})
	}

	for (const [name, entries] of options) {
		if (surface.types[name]) surface.types[name].options = entries
	}

	surface.deprecated = [...deprecated].sort()
	surface.words = [...words].sort()

	return surface
}

// MARK: Kotlin

/** A Kotlin literal back to its text: `"a\$b"` → `a$b`, `-1L` → `-1`. */
function kotlinLiteral(text) {
	return text.startsWith('"') ? JSON.parse(text.replaceAll('\\$', '$')) : text.replace(/L$/, '')
}

async function kotlinSurface(directory, packageName) {
	const sources = await Promise.all(
		(await filesIn(directory, '.kt')).map((file) => readFile(file, 'utf8')),
	)
	const aliases = new Map()

	aliases.packageName = packageName

	for (const source of sources) {
		for (const match of source.matchAll(/^public typealias (\w+) = (.+)$/gm)) {
			aliases.set(match[1], match[2])
		}
	}

	const surface = {
		apis: {},
		deprecated: [],
		facade: undefined,
		helpers: {},
		types: {},
		words: [],
	}
	const options = new Map()
	const deprecated = new Set()
	const words = new Set()
	// An annotation the document's deprecation writes; `level = DeprecationLevel.ERROR` marks a stub the app cannot call.
	const isDeprecation = (line) => line.trim().startsWith('@Deprecated(') && !line.includes('DeprecationLevel.ERROR')

	for (const source of sources) {
		// The native-i18n plugin's `public val OrderStatus.label: String get() = …`, its
		// `public val EnumOption<OrderStatus>.label` and `public val ValidationIssue.message`.
		for (const match of source.matchAll(/^public val (\w+)\.label: [\w.]*String get\(\) = /gm)) {
			words.add(match[1])
		}

		for (const match of source.matchAll(/^public val [\w.]*EnumOption<(\w+)>\.label: [\w.]*String get\(\) = /gm)) {
			words.add(`option:${match[1]}`)
		}

		if (/^public val [\w.]*ValidationIssue\.message: [\w.]*String get\(\) = /m.test(source)) {
			words.add('ValidationIssue.message')
		}

		// The native-ui plugin's `private val knownOptions: List<EnumOption<OrderStatus>> = listOf(EnumOption(…), …)`.
		const known = /^(?:@.*\n)?private val knownOptions: [\w.]*List<[\w.]*EnumOption<(\w+)>> = listOf\(\n([\s\S]*?)\n\)$/m.exec(source)

		if (known) {
			options.set(
				known[1],
				[...known[2].matchAll(/^ {4}[\w.]*EnumOption\((".*?"), (".*?"), \w+\.(\w+)\),$/gm)].map((match) => [
					kotlinLiteral(match[1]),
					kotlinLiteral(match[2]),
					lowerFirst(match[3]),
				]),
			)
		}

		// The query plugin's `public fun RoleApi.getConsoleRolesQuery(…): QueryRequest<…> =` extensions.
		const functions = [...source.matchAll(/^(?:@.*\n)*public fun (\w+)\.([`\w]+)\(/gm)]

		functions.forEach((match, position) => {
			const open = match.index + match[0].length - 1
			const list = balanced(source, open)
			const after = source.slice(open + list.length, functions[position + 1]?.index ?? source.length)
			const returns = /^: (.+) =\n/.exec(after)?.[1] ?? 'missing'

			if (match[0].split('\n').some(isDeprecation)) deprecated.add(`helper:${match[1]}.${unescape(match[2])}`)

			surface.helpers[match[1]] ??= []
			surface.helpers[match[1]].push(
				helperOf(
					match[2],
					splitTopLevel(list.slice(1, -1)),
					returns,
					after.slice(after.indexOf('=\n')),
					(parameter) => kotlinParameter(parameter, aliases),
					(type) => kotlinType(type, aliases),
				),
			)
		})

		const lines = source.split('\n')

		lines.forEach((line, index) => {
			const declaration = /^public (data class|class|sealed interface|typealias) (\w+)(.*)$/.exec(line)

			if (!declaration) return

			const [, keyword, name, rest] = declaration

			// The annotations right above the declaration, under its KDoc.
			for (let above = index - 1; above >= 0 && lines[above].startsWith('@'); above -= 1) {
				if (isDeprecation(lines[above])) deprecated.add(`type:${name}`)
			}

			if (keyword === 'typealias') {
				surface.types[name] = {
					kind: 'alias',
					target: kotlinType(aliases.get(name), aliases),
				}
				return
			}

			const text = lines.slice(index).join('\n')

			if (keyword === 'class' && rest.startsWith('(configuration: ')) {
				const body = blockAt(lines, index).join('\n')

				surface.facade = {
					name,
					tags: [...body.matchAll(/^ {4}public val ([`\w]+): \w+ = /gm)].map((match) => unescape(match[1])),
				}
				return
			}

			if (keyword === 'class' && rest.startsWith('(private val httpClient: ')) {
				const body = blockAt(lines, index).join('\n')

				for (const match of body.matchAll(/^ {4}(@Deprecated\(.*\))\n {4}public suspend fun ([`\w]+)\(/gm)) {
					if (isDeprecation(match[1])) deprecated.add(`method:${name}.${unescape(match[2])}`)
				}

				// `): List<@Serializable(with = X::class) Instant> = httpClient.send(`: the type ends at the last ` =`.
				surface.apis[name] = [...body.matchAll(/^ {4}public suspend fun ([`\w]+)\(([^()]*)\): (.+)$/gm)].map((match) => {
					const rest = body.slice(match.index + match[0].length)
					const own = rest.slice(0, rest.search(/\n(?: {4}\/\*\*| {4}public suspend fun )|$/))
					const statuses = /setOf\(([\d, ]*)\)|emptySet\(\)/.exec(own)

					return {
						name: unescape(match[1]),
						parameters: splitTopLevel(match[2]).map((parameter) => kotlinParameter(parameter, aliases)),
						returns: kotlinType(match[3].slice(0, match[3].lastIndexOf(' =')), aliases),
						success: statuses ? (statuses[1] ?? '').split(',').map((status) => status.trim()).filter(Boolean).map(Number) : 'none',
					}
				})
				return
			}

			if (keyword === 'class') {
				surface.types[name] = {
					kind: 'object',
					properties: [],
				}
				return
			}

			if (keyword === 'data class') {
				const parameters = /^public data class \w+\(\n([\s\S]*?)\n\)/m.exec(text)?.[1] ?? ''
				const properties = []
				let wireName

				let propertyDeprecated = false

				for (const parameterLine of parameters.split('\n')) {
					if (isDeprecation(parameterLine)) {
						propertyDeprecated = true
						continue
					}

					const serialName = /^ {4}@[\w.]*SerialName\((".*")\)$/.exec(parameterLine)

					if (serialName) {
						wireName = JSON.parse(serialName[1].replaceAll('\\$', '$'))
						continue
					}

					const property = /^ {4}public val ([`\w]+): (.+)$/.exec(parameterLine)

					if (property) {
						properties.push([unescape(property[1]), wireName, kotlinType(withoutDefault(property[2]), aliases)])
						if (propertyDeprecated) deprecated.add(`property:${name}.${unescape(property[1])}`)
						wireName = undefined
						propertyDeprecated = false
					}
				}

				surface.types[name] = {
					kind: 'object',
					properties,
				}
				return
			}

			const body = blockAt(lines, index).join('\n')

			if (rest.includes('OpenEnum<')) {
				const objects = [...body.matchAll(/^ {4}public data object (\w+) : \w+ \{\n {8}override val raw: [\w.]+ = (.+)\n {8}override val labelKey: [\w.]+ = (.+)$/gm)]

				surface.types[name] = {
					cases: objects.map((match) => [lowerFirst(match[1]), kotlinLiteral(match[2])]),
					kind: 'enum',
					labelKeys: objects.map((match) => [lowerFirst(match[1]), kotlinLiteral(match[3])]),
				}
				return
			}

			const discriminator = Object.fromEntries(
				[...body.matchAll(/UnionVariant<[^>]*>\(listOf\(([^)]*)\), .*, ::(\w+)\)/g)]
					.filter((match) => match[1].trim() !== '')
					.map((match) => [
						lowerFirst(match[2]),
						[...match[1].matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((value) => JSON.parse(`"${value[1].replaceAll('\\$', '$')}"`)),
					]),
			)

			const caseTypes = Object.fromEntries(
				[...body.matchAll(/^ {4}public data class (\w+)\(public val value: (.+)\) : \w+$/gm)].map((match) => [
					lowerFirst(match[1]),
					kotlinType(match[2], aliases),
				]),
			)

			surface.types[name] = {
				cases: Object.keys(caseTypes),
				caseTypes,
				discriminator,
				kind: 'union',
			}
		})
	}

	for (const [name, entries] of options) {
		if (surface.types[name]) surface.types[name].options = entries
	}

	surface.deprecated = [...deprecated].sort()
	surface.words = [...words].sort()

	return surface
}

// MARK: The model

/**
 * What the model says the surface is, without parameters and return types: the names both
 * extractors must find. Comparing Swift to it proves the extractors read every type, property,
 * case and method, so two empty readings can never pass as equal.
 */
function modelSurface(document, facade) {
	const types = {}
	const labels = new Map(enumLabels(document).map((entry) => [entry.typeName, entry.cases]))
	const deprecated = new Set()
	const objectOf = (named, request) => ({
		kind: 'object',
		properties: named.schema.properties
			.filter((property) => !(request && property.readOnly))
			.map((property) => [property.name, property.wireName]),
	})

	for (const named of document.schemas) {
		const kind = named.schema.kind
		const shapes = [
			[named.name, false],
			...(named.requestName ? [[named.requestName, true]] : []),
		]

		for (const [name, request] of shapes) {
			if (named.deprecated || named.schema.deprecated) deprecated.add(`type:${name}`)

			if (kind === 'object') {
				types[name] = objectOf(named, request)

				for (const property of named.schema.properties) {
					if (property.schema.deprecated && !(request && property.readOnly)) deprecated.add(`property:${name}.${property.name}`)
				}
			} else if (kind === 'enum') {
				const cases = labels.get(named.name) ?? []

				types[name] = {
					cases: named.schema.cases.map((entry) => [entry.name, String(entry.value)]),
					kind: 'enum',
					labelKeys: cases.map((entry) => [entry.name, entry.labelKey]),
					// Every named enum gets its options (the gate runs with `nativeUI` on).
					options: cases.map((entry) => [String(entry.value), entry.labelKey, entry.name]),
				}
			} else if (kind === 'union') {
				const mapping = named.schema.discriminator?.mapping ?? []
				const discriminator = {}

				for (const variant of named.schema.variants) {
					const values = mapping.filter((entry) => variant.schema.kind === 'ref' && entry.schema === variant.schema.name).map((entry) => entry.value)

					if (values.length > 0) discriminator[variant.name] = values
				}

				types[name] = {
					cases: named.schema.variants.map((variant) => variant.name),
					discriminator,
					kind: 'union',
				}
			} else {
				types[name] = {
					kind: 'alias',
				}
			}
		}
	}

	for (const operation of document.operations) {
		if (operation.errorCodeType) {
			types[operation.errorCodeType.name] = {
				cases: operation.errorCodeType.cases.map((entry) => [entry.name, String(entry.value)]),
				kind: 'enum',
				labelKeys: (labels.get(operation.errorCodeType.name) ?? []).map((entry) => [entry.name, entry.labelKey]),
			}
		}

		if (operation.deprecated) {
			const tag = document.tags.find((candidate) => candidate.name === operation.tag)

			deprecated.add(`method:${tag.typeName}.${operation.name}`)

			for (const helper of queryHelpers(document, tag).filter((entry) => entry.operation === operation)) {
				deprecated.add(`helper:${tag.typeName}.${helper.name}`)
			}
		}
	}

	return sorted({
		apis: Object.fromEntries(
			document.tags.map((tag) => [
				tag.typeName,
				document.operations
					.filter((operation) => operation.tag === tag.name)
					.map((operation) => [
						operation.name,
						operation.successStatuses,
						// The progress argument's name when the operation moves a file, else none.
						transfersFile(document, operation) ? progressParameterName(operation) : 'none',
						// And its timeout argument's.
						transfersFile(document, operation) ? timeoutParameterName(operation) : 'none',
					]),
			]),
		),
		// A tag with no helper gets no extension, as the plugins write none.
		helpers: Object.fromEntries(
			document.tags
				.map((tag) => [
					tag.typeName,
					queryHelpers(document, tag).map((helper) => ({
						invalidates: helper.invalidates ?? 'none',
						key:
							helper.kind === 'mutation'
								? 'none'
								: {
										parameters: [
											...new Set(
												helper.operation.parameters
													.filter(
														(parameter) =>
															parameter.location !== 'header' &&
															!(helper.kind === 'infinite' && parameter.name === helper.operation.pagination.cursorParameter),
													)
													.map((parameter) => parameter.wireName),
											),
										],
										path: helper.keyPath,
									},
						kind: helper.kind,
						name: helper.name,
					})),
				])
				.filter(([, helpers]) => helpers.length > 0),
		),
		deprecated: [...deprecated].sort(),
		facade: {
			name: facade ?? document.facadeName,
			tags: document.tags.map((tag) => tag.identifier),
		},
		types,
		// The gate runs with `nativeI18n` on: every enum, named or an error-code one, gets its words.
		words: [
			...Object.entries(types)
				.filter(([, type]) => type.kind === 'enum')
				.flatMap(([name]) => [name, `option:${name}`]),
			'ValidationIssue.message',
		].sort(),
	})
}

/** The name of a method's progress argument (typed `TransferProgressHandler?`), else `none`. */
function progressOf(method) {
	return method.parameters.find(([, type]) => /\bTransferProgressHandler\b/.test(type))?.[0] ?? 'none'
}

/** The name of a method's timeout argument (typed `Duration?`: Swift's and `kotlin.time`'s), else `none`. */
function timeoutOf(method) {
	return method.parameters.find(([, type]) => type === 'Duration?')?.[0] ?? 'none'
}

/** A platform surface with only what the model names: method names, no parameters or return types. */
function namesOnly(surface) {
	return sorted({
		...surface,
		apis: Object.fromEntries(Object.entries(surface.apis).map(([name, methods]) => [name, methods.map((method) => [method.name, method.success, progressOf(method), timeoutOf(method)])])),
		helpers: Object.fromEntries(
			Object.entries(surface.helpers).map(([name, helpers]) => [
				name,
				helpers.map(({ invalidates, key, kind, name: helperName }) => ({
					invalidates,
					key,
					kind,
					name: helperName,
				})),
			]),
		),
		types: Object.fromEntries(
			Object.entries(surface.types).map(([name, type]) => [
				name,
				type.kind === 'object'
					? {
							...type,
							properties: type.properties.map(([property, wireName]) => [property, wireName]),
						}
					: type.kind === 'union'
						? {
								cases: type.cases,
								discriminator: type.discriminator,
								kind: type.kind,
							}
						: type.kind === 'alias'
							? {
									kind: type.kind,
								}
							: type,
			]),
		),
	})
}

// MARK: Comparing

/** Objects with sorted keys, so two surfaces print and compare the same way. */
function sorted(value) {
	if (Array.isArray(value)) return value.map(sorted)

	if (value !== null && typeof value === 'object') {
		return Object.fromEntries(
			Object.keys(value)
				.sort()
				.map((key) => [key, sorted(value[key])]),
		)
	}

	return value
}

/** Every path where `left` and `right` differ, as `path: swift … ≠ kotlin …`. */
function differences(left, right, at = '') {
	if (JSON.stringify(left) === JSON.stringify(right)) return []

	const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

	if (isObject(left) && isObject(right)) {
		const keys = [...new Set([...Object.keys(left), ...Object.keys(right)])].sort()

		return keys.flatMap((key) => differences(left[key], right[key], at === '' ? key : `${at}.${key}`))
	}

	return [`${at}: swift ${JSON.stringify(left)} ≠ kotlin ${JSON.stringify(right)}`]
}

await rm(WORK, {
	force: true,
	recursive: true,
})

let failed = 0
const totals = {
	enums: 0,
	fixtures: 0,
	helpers: 0,
	methods: 0,
	objects: 0,
	types: 0,
	unions: 0,
}

for (const fixture of FIXTURES) {
	const out = path.join(WORK, fixture.module)
	const facade = fixture.facade
		? {
				facade: fixture.facade,
			}
		: {}

	const { document } = await generate(
		{
			input: {
				path: path.join(ROOT, fixture.file),
			},
			output: {
				clean: true,
				path: path.join(out, 'swift'),
			},
			plugins: [
				pluginSwift({
					module: fixture.module,
					nativeI18n: true,
					nativeUI: true,
					...facade,
				}),
			],
		},
		{
			logger: silent,
			workingDirectory: ROOT,
		},
	)
	await generate(
		{
			input: {
				path: path.join(ROOT, fixture.file),
			},
			output: {
				clean: true,
				path: path.join(out, 'kotlin'),
			},
			plugins: [
				pluginKotlin({
					nativeI18n: true,
					nativeUI: true,
					packageName: `com.turystack.molda.parity.${fixture.kotlinPackage}`,
					...facade,
				}),
			],
		},
		{
			logger: silent,
			workingDirectory: ROOT,
		},
	)

	const swift = sorted(await swiftSurface(path.join(out, 'swift')))
	const kotlin = sorted(
		await kotlinSurface(path.join(out, 'kotlin'), `com.turystack.molda.parity.${fixture.kotlinPackage}`),
	)

	await mkdir(out, {
		recursive: true,
	})
	await writeFile(path.join(out, 'swift.surface.json'), `${JSON.stringify(swift, null, 2)}\n`)
	await writeFile(path.join(out, 'kotlin.surface.json'), `${JSON.stringify(kotlin, null, 2)}\n`)
	await writeFile(path.join(out, 'model.surface.json'), `${JSON.stringify(modelSurface(document, fixture.facade), null, 2)}\n`)

	const kinds = Object.values(swift.types).map((type) => type.kind)
	const methods = Object.values(swift.apis).reduce((sum, list) => sum + list.length, 0)
	const helpers = Object.values(swift.helpers).reduce((sum, list) => sum + list.length, 0)
	const model = modelSurface(document, fixture.facade)
	const found = [
		...differences(namesOnly(swift), model).map((line) => `model: ${line.replace('≠ kotlin', '≠ model')}`),
		...differences(swift, kotlin),
	]
	const empty = kinds.length === 0 || swift.facade === undefined

	totals.fixtures += 1
	totals.types += kinds.length
	totals.objects += kinds.filter((kind) => kind === 'object').length
	totals.enums += kinds.filter((kind) => kind === 'enum').length
	totals.unions += kinds.filter((kind) => kind === 'union').length
	totals.methods += methods
	totals.helpers += helpers

	const summary = `${kinds.length} types, ${Object.keys(swift.apis).length} APIs, ${methods} methods, ${helpers} query helpers`

	if (found.length === 0 && !empty) {
		console.log(`parity ${fixture.file}: equal (${summary})`)
		continue
	}

	failed += 1
	console.log(`parity ${fixture.file}: ${empty ? 'nothing extracted' : `${found.length} differences`} (${summary})`)

	for (const line of found) {
		console.log(`  ${line}`)
	}
}

console.log(
	`\nparity: ${totals.fixtures - failed}/${totals.fixtures} fixtures equal; ${totals.types} types (${totals.objects} objects, ${totals.enums} enums, ${totals.unions} unions), ${totals.methods} methods, ${totals.helpers} query helpers compared`,
)

process.exit(failed === 0 ? 0 : 1)
