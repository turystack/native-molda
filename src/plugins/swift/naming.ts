/**
 * Swift's keywords: an identifier spelled like one is written in backticks
 * (`` `default` ``). The list is every keyword the Swift book reserves in
 * declarations, statements and expressions, plus `Type` and `Protocol`, which
 * break a member access (`Pet.Type`).
 */
const RESERVED_WORDS = new Set([
	'Any',
	'Protocol',
	'Self',
	'Type',
	'_',
	'as',
	'associatedtype',
	'await',
	'break',
	'case',
	'catch',
	'class',
	'continue',
	'default',
	'defer',
	'deinit',
	'do',
	'else',
	'enum',
	'extension',
	'fallthrough',
	'false',
	'fileprivate',
	'for',
	'func',
	'guard',
	'if',
	'import',
	'in',
	'init',
	'inout',
	'internal',
	'is',
	'let',
	'nil',
	'open',
	'operator',
	'precedencegroup',
	'private',
	'protocol',
	'public',
	'repeat',
	'rethrows',
	'return',
	'self',
	'static',
	'struct',
	'subscript',
	'super',
	'switch',
	'throw',
	'throws',
	'true',
	'try',
	'typealias',
	'var',
	'where',
	'while',
])

/** Whether `name` is a Swift keyword, so it needs backticks to be an identifier. */
export function isReservedWord(name: string): boolean {
	return RESERVED_WORDS.has(name)
}

/** `name` as a Swift identifier: `default` → `` `default` ``, `name` → `name`. */
export function escapeIdentifier(name: string): string {
	return isReservedWord(name) ? `\`${name}\`` : name
}

/** Whether `name` can be a Swift identifier once escaped. */
export function isIdentifier(name: string): boolean {
	return /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && name !== '_'
}

/** `text` as a Swift string literal: quotes, backslashes and control characters escaped. */
export function stringLiteral(text: string): string {
	let escaped = ''

	for (const character of text) {
		const code = character.codePointAt(0) ?? 0

		if (character === '\\') {
			escaped += '\\\\'
		} else if (character === '"') {
			escaped += '\\"'
		} else if (character === '\n') {
			escaped += '\\n'
		} else if (character === '\r') {
			escaped += '\\r'
		} else if (character === '\t') {
			escaped += '\\t'
		} else if (code < 0x20 || code === 0x7f) {
			escaped += `\\u{${code.toString(16)}}`
		} else {
			escaped += character
		}
	}

	return `"${escaped}"`
}

/**
 * `text` as a Swift raw string literal (`#"^\d+$"#`), so a regular expression
 * keeps its backslashes as written. The number of `#` grows until no `"#…`
 * inside the text can close the literal early.
 */
export function rawStringLiteral(text: string): string {
	const hasControl = [
		...text,
	].some((character) => {
		const code = character.codePointAt(0) ?? 0

		return code < 0x20 || code === 0x7f
	})

	if (hasControl) {
		return stringLiteral(text)
	}

	let hashes = '#'

	while (text.includes(`"${hashes}`) || text.includes(`\\${hashes}`)) {
		hashes += '#'
	}

	return `${hashes}"${text}"${hashes}`
}

/** `pet` → `Pet`: the first letter in capitals, the rest as it is. */
export function upperFirst(name: string): string {
	return name.charAt(0).toUpperCase() + name.slice(1)
}

/** A doc comment from free text: one `///` line per line, nothing for no text. */
export function docComment(text: string | undefined, indent = ''): string[] {
	if (!text || text.trim() === '') {
		return []
	}

	return text
		.trim()
		.split(/\r?\n/)
		.map((line) =>
			line.trim() === '' ? `${indent}///` : `${indent}/// ${line.trimEnd()}`,
		)
}
