import path from 'node:path'

import { KotlinFile } from './kotlin-file.js'
import { facadeName, SchemaIndex } from './kotlin-schemas.js'
import { isValidPackageName } from './kotlin-syntax.js'
import { KotlinTypes } from './kotlin-types.js'
import type { KotlinPluginOptions } from './options.js'

import type { MoldaDocument } from '@/model/types.js'
import type { GeneratedFile } from '@/plugin/types.js'

/** What the three Kotlin plugins derive from one document the same way. */
export class KotlinGeneration {
	readonly index: SchemaIndex
	readonly facade: string
	readonly packageNames: ReadonlySet<string>
	/** The classes the document deprecates: a file that names one suppresses the warning for itself. */
	readonly deprecatedNames: ReadonlySet<string>
	private readonly directory: string

	constructor(
		readonly document: MoldaDocument,
		readonly options: KotlinPluginOptions,
	) {
		if (!isValidPackageName(options.packageName)) {
			throw new Error(
				`packageName "${options.packageName}" is not a Kotlin package name (dot-separated identifiers: com.acme.api)`,
			)
		}

		this.index = new SchemaIndex(document)
		this.facade = facadeName(document, options.facade)

		if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(this.facade)) {
			throw new Error(`facade "${this.facade}" is not a Kotlin class name`)
		}

		this.packageNames = this.index.packageNames(this.facade)
		this.deprecatedNames = new Set(
			document.schemas
				.filter((named) => named.deprecated || named.schema.deprecated)
				.flatMap((named) => [
					this.index.className(named.name, 'response'),
					this.index.className(named.name, 'request'),
				]),
		)
		this.directory = path.posix.join(
			options.output ?? '.',
			...options.packageName.split('.'),
		)
	}

	/** A file of the package, that knows the package's names and its deprecated ones. */
	newFile(): KotlinFile {
		return new KotlinFile(
			this.options.packageName,
			this.packageNames,
			this.deprecatedNames,
		)
	}

	typesFor(file: KotlinFile): KotlinTypes {
		return new KotlinTypes(file, this.index)
	}

	/** `<output>/<package path>/<fileName>.kt`. */
	filePath(fileName: string): string {
		return path.posix.join(this.directory, `${fileName}.kt`)
	}

	/** Files in path order, so a plugin's output never depends on map order. */
	sorted(files: GeneratedFile[]): GeneratedFile[] {
		return [
			...files,
		].sort((left, right) =>
			left.path < right.path ? -1 : left.path > right.path ? 1 : 0,
		)
	}
}
