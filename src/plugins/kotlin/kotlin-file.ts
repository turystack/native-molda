import { escapePackageName } from './kotlin-syntax.js'

import { GENERATED_HEADER } from '@/plugin/write-output.js'

/** Packages Kotlin imports into every file: their names need no import line. */
const DEFAULT_IMPORT_PACKAGES = new Set([
	'kotlin',
	'kotlin.annotation',
	'kotlin.collections',
	'kotlin.comparisons',
	'kotlin.io',
	'kotlin.jvm',
	'kotlin.ranges',
	'kotlin.sequences',
	'kotlin.text',
])

const EMPTY_SCOPE: ReadonlySet<string> = new Set()

function packageOf(qualifiedName: string): string {
	const dot = qualifiedName.lastIndexOf('.')

	return dot === -1 ? '' : qualifiedName.slice(0, dot)
}

function simpleNameOf(qualifiedName: string): string {
	return qualifiedName.slice(qualifiedName.lastIndexOf('.') + 1)
}

/**
 * One Kotlin source file being written: its package and its imports. A type
 * is written by its simple name when that name means it here, and fully
 * qualified when something shadows it: a generated type of the same name in
 * the package (a schema called `Field` or `String`), a nested declaration
 * in `scope` (an enum case called `String`), or another import of that name.
 */
export class KotlinFile {
	private readonly imports = new Map<string, string>()
	private readonly optIns = new Set<string>()

	constructor(
		/** The package every generated file declares. */
		readonly packageName: string,
		/** Every top-level name the plugins declare in that package. */
		private readonly packageNames: ReadonlySet<string>,
		/**
		 * The package's classes the document deprecates. A file that names one
		 * suppresses the warning for itself (`@file:Suppress("DEPRECATION")`):
		 * generated code using a deprecated schema is not the app using it, and
		 * the app's own uses still warn.
		 */
		private readonly deprecatedNames: ReadonlySet<string> = EMPTY_SCOPE,
	) {}

	/** A type, function or annotation from another package, by its qualified name. */
	use(qualifiedName: string, scope: ReadonlySet<string> = EMPTY_SCOPE): string {
		const simpleName = simpleNameOf(qualifiedName)
		const shadowed = this.packageNames.has(simpleName) || scope.has(simpleName)

		if (shadowed) {
			return escapePackageName(qualifiedName)
		}

		if (DEFAULT_IMPORT_PACKAGES.has(packageOf(qualifiedName))) {
			return simpleName
		}

		const imported = this.imports.get(simpleName)

		if (imported !== undefined && imported !== qualifiedName) {
			return escapePackageName(qualifiedName)
		}

		this.imports.set(simpleName, qualifiedName)

		return simpleName
	}

	/** An extension function from another package: imported, called by its simple name. */
	useFunction(qualifiedName: string): string {
		this.imports.set(`fun ${qualifiedName}`, qualifiedName)

		return simpleNameOf(qualifiedName)
	}

	/** Opts the whole file in to an API marked `@RequiresOptIn` (kotlinx's `ExperimentalSerializationApi`). */
	optIn(qualifiedName: string): void {
		this.optIns.add(this.use(qualifiedName))
	}

	/** A type this package declares, qualified when a nested declaration in `scope` shadows it. */
	local(name: string, scope: ReadonlySet<string> = EMPTY_SCOPE): string {
		return scope.has(name)
			? `${escapePackageName(this.packageName)}.${name}`
			: name
	}

	/**
	 * The file: header, package, sorted imports, then `body`. A name looked
	 * up but not written (a type mapped to decide a rule) is not imported.
	 */
	render(body: string): string {
		const imports = [
			...new Set(this.imports.values()),
		]
			.filter((qualifiedName) =>
				new RegExp(`\\b${simpleNameOf(qualifiedName)}\\b`).test(
					`${body}\n${[
						...this.optIns,
					].join('\n')}`,
				),
			)
			.sort()
			.map((qualifiedName) => `import ${escapePackageName(qualifiedName)}`)
		const importBlock = imports.length > 0 ? `${imports.join('\n')}\n\n` : ''

		const optIn =
			this.optIns.size > 0
				? `@file:OptIn(${[
						...this.optIns,
					]
						.sort()
						.map((name) => `${name}::class`)
						.join(', ')})\n\n`
				: ''

		const usesDeprecated = [
			...this.deprecatedNames,
		].some((name) => new RegExp(`\\b${name}\\b`).test(body))
		const suppress = usesDeprecated ? '@file:Suppress("DEPRECATION")\n' : ''
		const annotations =
			optIn !== '' || suppress !== ''
				? `${suppress}${optIn === '' ? '\n' : optIn}`
				: ''

		return `${GENERATED_HEADER}\n${annotations}package ${escapePackageName(this.packageName)}\n\n${importBlock}${body.trimEnd()}\n`
	}
}
