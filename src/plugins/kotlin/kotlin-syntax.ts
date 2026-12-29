/**
 * Kotlin's spelling: identifiers, literals and KDoc. Everything a generated
 * file writes as source goes through here, so a name or a text from the
 * document can never break out of its place.
 */

/** Kotlin's hard keywords: never an identifier unless escaped with backticks. */
export const KOTLIN_HARD_KEYWORDS: ReadonlySet<string> = new Set([
	'as',
	'break',
	'class',
	'continue',
	'do',
	'else',
	'false',
	'for',
	'fun',
	'if',
	'in',
	'interface',
	'is',
	'null',
	'object',
	'package',
	'return',
	'super',
	'this',
	'throw',
	'true',
	'try',
	'typealias',
	'typeof',
	'val',
	'var',
	'when',
	'while',
])

/** `in` → `` `in` ``; any other identifier stays as it is. */
export function escapeIdentifier(name: string): string {
	return KOTLIN_HARD_KEYWORDS.has(name) ? `\`${name}\`` : name
}

/** A package name with every keyword segment escaped: `com.acme.in` → ``com.acme.`in` ``. */
export function escapePackageName(packageName: string): string {
	return packageName.split('.').map(escapeIdentifier).join('.')
}

/** Checks a package name: dot-separated identifiers, each opening with a letter or `_`. */
export function isValidPackageName(packageName: string): boolean {
	return /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/.test(packageName)
}

/** A Kotlin string literal: `"a \"b\" \$c"`. `$` is escaped, so nothing in the text is a template. */
export function stringLiteral(value: string): string {
	let escaped = ''

	for (const character of value) {
		const code = character.codePointAt(0) ?? 0

		if (character === '\\') {
			escaped += '\\\\'
		} else if (character === '"') {
			escaped += '\\"'
		} else if (character === '$') {
			escaped += '\\$'
		} else if (character === '\n') {
			escaped += '\\n'
		} else if (character === '\r') {
			escaped += '\\r'
		} else if (character === '\t') {
			escaped += '\\t'
		} else if (code < 0x20 || code === 0x7f) {
			escaped += `\\u${code.toString(16).padStart(4, '0')}`
		} else {
			escaped += character
		}
	}

	return `"${escaped}"`
}

/** A number as a `Double` literal: `1` → `1.0`, `0.5` → `0.5`. */
export function doubleLiteral(value: number): string {
	const text = String(value)

	return /[.eE]/.test(text) ? text : `${text}.0`
}

/** A number as a `Float` literal: `1` → `1.0f`. */
export function floatLiteral(value: number): string {
	return `${doubleLiteral(value)}f`
}

/** A number as a `Long` literal: `1` → `1L`. */
export function longLiteral(value: number): string {
	return `${value}L`
}

/**
 * A KDoc block at `indent`, or nothing when there is no text. `*\/` and `/*`
 * are written as HTML entities: Kotlin nests block comments, so either one
 * would end or open a comment inside the KDoc.
 */
export function kdoc(lines: string[], indent: string): string {
	const text = lines
		.join('\n\n')
		.replaceAll('*/', '*&#47;')
		.replaceAll('/*', '/&#42;')
		.trim()

	if (text === '') {
		return ''
	}

	const body = text
		.split('\n')
		.map((line) =>
			line.trim() === '' ? `${indent} *` : `${indent} * ${line.trimEnd()}`,
		)
		.join('\n')

	return `${indent}/**\n${body}\n${indent} */\n`
}

/** Indents every non-empty line of `text` by `indent`. */
export function indentLines(text: string, indent: string): string {
	return text
		.split('\n')
		.map((line) => (line === '' ? line : `${indent}${line}`))
		.join('\n')
}
