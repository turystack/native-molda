import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

// The README's code is code the gates run. Each Swift and Kotlin snippet of "The generated surface"
// is, word for word, a `README:begin` … `README:end` region of the end-to-end behaviour tests, which
// compile it against a generated client and run it (those of "Words through native-i18n", of the
// native-i18n gate's tests); the native-molda.config.ts block is typechecked and run
// by e2e/cli/run.mjs; the install fragments name what the runtimes and the e2e builds really use.

const ROOT = path.resolve(import.meta.dirname, '..')

async function text(relative: string): Promise<string> {
	return readFile(path.join(ROOT, relative), 'utf8')
}

/** The fenced blocks of `markdown` in `language`, in order, without their fences. */
function blocks(markdown: string, language: string): string[] {
	return [
		...markdown.matchAll(
			new RegExp(`^\`\`\`${language}\\n([\\s\\S]*?)^\`\`\`$`, 'gm'),
		),
	].map((match) => match[1]!.trimEnd())
}

/** The README regions of a test file, in order, each moved left by its own indentation. */
function regions(source: string): string[] {
	return [
		...source.matchAll(/^ *\/\/ README:begin\n([\s\S]*?)^ *\/\/ README:end$/gm),
	].map((match) => {
		const lines = match[1]!.trimEnd().split('\n')
		const indent = Math.min(
			...lines
				.filter((line) => line.trim() !== '')
				.map((line) => /^ */.exec(line)![0].length),
		)

		return lines.map((line) => line.slice(indent)).join('\n')
	})
}

/** The part of the README between two `## ` headings. */
function section(markdown: string, heading: string): string {
	const start = markdown.indexOf(`\n## ${heading}\n`)
	const end = markdown.indexOf('\n## ', start + 1)

	expect(start, `the README has a "${heading}" section`).toBeGreaterThan(-1)

	return markdown.slice(start, end === -1 ? undefined : end)
}

describe('README.md', () => {
	it('shows each Swift snippet of the generated surface as the Swift gate compiles and runs it', async () => {
		const surface = section(await text('README.md'), 'The generated surface')
		const tested = regions(
			await text('e2e/swift/Tests/BehaviourTests/ReadmeTests.swift'),
		)

		expect(tested.length).toBeGreaterThanOrEqual(7)
		expect(blocks(surface, 'swift')).toEqual(tested)
	})

	it('shows each Kotlin snippet of the generated surface as the Kotlin gate compiles and runs it', async () => {
		const surface = section(await text('README.md'), 'The generated surface')
		const tested = regions(
			await text(
				'e2e/kotlin/src/test/kotlin/com/turystack/molda/e2e/ReadmeTest.kt',
			),
		)

		expect(tested.length).toBeGreaterThanOrEqual(7)
		expect(blocks(surface, 'kotlin')).toEqual(tested)
	})

	it('shows the native-i18n snippets as the native-i18n gate compiles and runs them, on both platforms', async () => {
		const words = section(await text('README.md'), 'Words through native-i18n')
		const swift = regions(
			await text('e2e/native-i18n/swift/Tests/WordsTests/WordsTests.swift'),
		)
		const kotlin = regions(
			await text(
				'e2e/native-i18n/android/words/src/test/kotlin/com/turystack/molda/e2e/words/WordsTest.kt',
			),
		)

		expect(swift).toHaveLength(1)
		expect(kotlin).toHaveLength(1)
		expect(blocks(words, 'swift')).toEqual(swift)
		expect(blocks(words, 'kotlin')).toEqual(kotlin)
	})

	it('has one native-molda.config.ts block, the one e2e/cli typechecks and runs', async () => {
		const configs = blocks(await text('README.md'), 'ts').filter((block) =>
			block.startsWith('// native-molda.config.ts\n'),
		)

		expect(configs).toHaveLength(1)
		expect(configs[0]).toContain("from '@turystack/native-molda/kotlin'")
		expect(configs[0]).toContain("from '@turystack/native-molda/swift'")
		expect(await text('e2e/cli/run.mjs')).toContain(
			'```ts\\n(\\/\\/ native-molda\\.config\\.ts\\n',
		)
	})

	it('installs the Swift runtime as the Swift gate depends on it', async () => {
		const install = blocks(
			section(await text('README.md'), 'Adding the runtime'),
			'swift',
		).join('\n')
		const gate = await text('e2e/swift/run.mjs')
		const manifest = await text('runtime/swift/Package.swift')

		expect(install).toContain(
			'.package(path: "node_modules/@turystack/native-molda/runtime/swift")',
		)
		expect(gate).toContain(
			`const runtimeProduct = '.product(name: "MoldaRuntime", package: "swift")'`,
		)
		expect(install).toContain(
			'.product(name: "MoldaRuntime", package: "swift")',
		)
		expect(gate).toContain(
			`const queryProduct = '.product(name: "MoldaQuery", package: "swift")'`,
		)
		expect(install).toContain('.product(name: "MoldaQuery", package: "swift")')
		expect(manifest).toContain(
			'.library(name: "MoldaQuery", targets: ["MoldaQuery"])',
		)
		expect(manifest).toContain('// swift-tools-version: 6.0')
		expect(manifest).toContain('platforms: [.iOS(.v17), .macOS(.v14)]')
		expect(manifest).toContain(
			'.library(name: "MoldaRuntime", targets: ["MoldaRuntime"])',
		)
	})

	it('installs the Kotlin runtime with the coordinates and versions it is built with', async () => {
		const readme = section(await text('README.md'), 'Adding the runtime')
		const install = blocks(readme, 'kotlin').join('\n')
		const build = await text('runtime/kotlin/build.gradle.kts')
		const settings = await text('runtime/kotlin/settings.gradle.kts')
		const versions = await text('runtime/kotlin/gradle/libs.versions.toml')
		const versionOf = (name: string): string =>
			new RegExp(`^${name} = "([^"]+)"$`, 'm').exec(versions)![1]!

		expect(build).toContain('group = "com.turystack.molda"')
		expect(build).toContain('version = "0.1.0"')
		expect(settings).toContain('rootProject.name = "molda-runtime"')
		expect(install).toContain(
			'implementation("com.turystack.molda:molda-runtime:0.1.0")',
		)
		expect(await text('e2e/kotlin/build.gradle.kts')).toContain(
			'implementation("com.turystack.molda:molda-runtime:0.1.0")',
		)
		expect(settings).toContain('include("molda-query")')
		expect(await text('runtime/kotlin/query/build.gradle.kts')).toContain(
			'group = "com.turystack.molda"',
		)
		expect(install).toContain(
			'implementation("com.turystack.molda:molda-query:0.1.0")',
		)
		expect(await text('e2e/kotlin/build.gradle.kts')).toContain(
			'implementation("com.turystack.molda:molda-query:0.1.0")',
		)
		expect(install).toContain(
			'includeBuild("node_modules/@turystack/native-molda/runtime/kotlin")',
		)
		expect(install).toContain(
			`id("org.jetbrains.kotlin.plugin.serialization") version "${versionOf('kotlin')}"`,
		)
		expect(install).toContain(
			`implementation("io.ktor:ktor-client-okhttp:${versionOf('ktor')}")`,
		)
	})
})
