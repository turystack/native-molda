import { spawn } from 'node:child_process'
import {
	access,
	mkdir,
	readdir,
	readFile,
	rm,
	rmdir,
	writeFile,
} from 'node:fs/promises'
import path from 'node:path'

import type { PluginFile } from '@/plugin/write-output.js'
import { finalContent } from '@/plugin/write-output.js'

/**
 * A command run over the generated sources before they are written: the
 * program and its first arguments in `command`, the files appended.
 */
export type Formatter = {
	/** Named in errors and in the timings: `swift-format`. */
	name: string
	/** The files it formats, by extension with its dot: `['.swift']`. */
	extensions: string[]
	/** The program and its first arguments; the absolute paths of the files are appended. */
	command: string[]
	/**
	 * Whether a run that exited with a code other than 0 still formatted its files: ktlint's
	 * exit 1 when only violations it cannot fix remain. Absent, any code but 0 fails the run.
	 */
	accepts?: (run: FormatterRun) => boolean
}

/** A run of a formatter's command that ended with an exit code: the code and what it printed. */
export type FormatterRun = {
	code: number
	output: string
}

export type FormatterOptions = {
	/** Replaces the default command (the program and its first arguments). */
	command?: string[]
}

/** The staging directory inside the output, where formatters see the files. */
export const FORMAT_DIRECTORY = '.molda-format'

/** At most this many files per run of a formatter's command. */
const FILES_PER_RUN = 200

/** How many lines of a failed formatter's output its error quotes. */
const QUOTED_LINES = 10

/** Xcode's swift-format, rewriting the files in place. */
export function swiftFormat(options: FormatterOptions = {}): Formatter {
	return {
		command: options.command ?? [
			'xcrun',
			'swift-format',
			'format',
			'--in-place',
		],
		extensions: [
			'.swift',
		],
		name: 'swift-format',
	}
}

/** What ktlint's plain reporter adds to a violation it cannot fix; a file it cannot parse and a rule that crashed have none. */
const KTLINT_CANNOT_FIX = '(cannot be auto-corrected)'

/** A line of ktlint's plain reporter: `<file>:<line>:<column>: <message> (<rule>)`. */
const KTLINT_VIOLATION = /:\d+:\d+: /

/**
 * Whether ktlint exited 1 only for violations it reports as impossible to fix (a line longer than
 * the limit, a name its rules dislike): the files are formatted, which is a formatter's job. A
 * Kotlin file it cannot parse, a rule that crashed, a bad option or any other code still fails.
 */
function ktlintOnlyUnfixableViolationsLeft(run: FormatterRun): boolean {
	if (run.code !== 1) {
		return false
	}

	const violations = run.output
		.split('\n')
		.filter((line) => KTLINT_VIOLATION.test(line))

	return (
		violations.length > 0 &&
		violations.every((line) => line.includes(KTLINT_CANNOT_FIX))
	)
}

/**
 * ktlint, fixing what it can (`--format`). Violations it cannot fix make it exit 1; the files are
 * formatted all the same, so that exit passes (`ktlintOnlyUnfixableViolationsLeft`). Linting is `ktlint`'s
 * own run, not generation's.
 */
export function ktlint(options: FormatterOptions = {}): Formatter {
	return {
		accepts: ktlintOnlyUnfixableViolationsLeft,
		command: options.command ?? [
			'ktlint',
			'--format',
		],
		extensions: [
			'.kt',
		],
		name: 'ktlint',
	}
}

/** Names what is wrong with a `format` list, as `validateConfig` does for the rest. */
export function validateFormatters(value: unknown, source: string): void {
	const valid =
		Array.isArray(value) &&
		value.every(
			(formatter) =>
				typeof formatter === 'object' &&
				formatter !== null &&
				typeof formatter.name === 'string' &&
				formatter.name !== '' &&
				Array.isArray(formatter.extensions) &&
				formatter.extensions.length > 0 &&
				formatter.extensions.every(
					(extension: unknown) =>
						typeof extension === 'string' && extension.startsWith('.'),
				) &&
				Array.isArray(formatter.command) &&
				formatter.command.length > 0 &&
				formatter.command.every(
					(part: unknown) => typeof part === 'string' && part !== '',
				) &&
				(formatter.accepts === undefined ||
					typeof formatter.accepts === 'function'),
		)

	if (!valid) {
		throw new Error(
			`${source}: format must be a list of { name, extensions: ['.swift'], command: ['program', ...], accepts? } (swiftFormat(), ktlint(), ...)`,
		)
	}
}

type CommandResult = {
	code: number | null
	signal: NodeJS.Signals | null
	output: string
	error?: Error
}

function runCommand(
	command: string[],
	workingDirectory: string,
): Promise<CommandResult> {
	return new Promise((resolve) => {
		const chunks: Buffer[] = []
		const child = spawn(command[0]!, command.slice(1), {
			cwd: workingDirectory,
			stdio: [
				'ignore',
				'pipe',
				'pipe',
			],
		})

		child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk))
		child.stderr.on('data', (chunk: Buffer) => chunks.push(chunk))
		child.on('error', (error) =>
			resolve({
				code: null,
				error,
				output: Buffer.concat(chunks).toString('utf8'),
				signal: null,
			}),
		)
		child.on('close', (code, signal) =>
			resolve({
				code,
				output: Buffer.concat(chunks).toString('utf8'),
				signal,
			}),
		)
	})
}

function quoted(output: string): string {
	const lines = output
		.split('\n')
		.map((line) => line.trimEnd())
		.filter((line) => line !== '')

	if (lines.length === 0) {
		return ''
	}

	const shown = lines.slice(0, QUOTED_LINES)
	const more =
		lines.length > QUOTED_LINES
			? `\n  … ${lines.length - QUOTED_LINES} more lines`
			: ''

	return `\n  ${shown.join('\n  ')}${more}`
}

/** One run of `formatter` over `files`; throws with its exit code and first lines when it fails. */
async function runFormatter(
	formatter: Formatter,
	files: string[],
	workingDirectory: string,
): Promise<void> {
	for (let start = 0; start < files.length; start += FILES_PER_RUN) {
		const batch = files.slice(start, start + FILES_PER_RUN)
		const result = await runCommand(
			[
				...formatter.command,
				...batch,
			],
			workingDirectory,
		)

		if (result.error) {
			throw new Error(
				`The formatter ${formatter.name} failed: ${formatter.command[0]} could not start (${result.error.message})`,
			)
		}

		if (
			result.code !== 0 &&
			!(
				result.code !== null &&
				formatter.accepts?.({
					code: result.code,
					output: result.output,
				})
			)
		) {
			const ending =
				result.code === null ? `signal ${result.signal}` : `exit ${result.code}`

			throw new Error(
				`The formatter ${formatter.name} failed (${ending}): ${formatter.command.join(' ')} on ${batch.length} files${quoted(result.output)}`,
			)
		}
	}
}

export type FormatTiming = {
	name: string
	milliseconds: number
}

/**
 * Formats `files` with each formatter in turn, in a staging copy under
 * `<output>/.molda-format/`, and returns them with the formatted contents.
 * The staging directory is removed before and after, whatever happens; on a
 * failure nothing of the output is touched.
 */
export async function formatFiles(
	files: PluginFile[],
	formatters: Formatter[],
	options: {
		output: string
		workingDirectory: string
		onTiming: (timing: FormatTiming) => void
	},
): Promise<PluginFile[]> {
	if (formatters.length === 0) {
		return files
	}

	const staging = path.join(options.output, FORMAT_DIRECTORY)
	const staged = new Map<string, string>()
	// The outermost folder this run creates, removed again after a failed first run.
	let created: string | undefined
	let probe = options.output

	while (
		!(await access(probe).then(
			() => true,
			() => false,
		))
	) {
		created = probe

		const parent = path.dirname(probe)

		if (parent === probe) {
			break
		}

		probe = parent
	}

	await rm(staging, {
		force: true,
		recursive: true,
	})

	try {
		for (const file of files) {
			const normalized = path.posix.normalize(file.path)
			const target = path.join(staging, normalized)

			// A path that leaves the staging directory is refused later by the writer, with its plugin named.
			if (!target.startsWith(`${staging}${path.sep}`)) {
				continue
			}

			await mkdir(path.dirname(target), {
				recursive: true,
			})
			await writeFile(target, finalContent(file))
			staged.set(file.path, target)
		}

		for (const formatter of formatters) {
			const started = performance.now()
			const targets = files
				.filter((file) =>
					formatter.extensions.includes(path.posix.extname(file.path)),
				)
				.map((file) => staged.get(file.path))
				.filter((target): target is string => target !== undefined)
				.sort()

			if (targets.length > 0) {
				await runFormatter(formatter, targets, options.workingDirectory)
			}

			for (const [relative, target] of staged) {
				try {
					await access(target)
				} catch {
					throw new Error(
						`The formatter ${formatter.name} failed: it deleted ${relative}; a formatter must rewrite files in place`,
					)
				}
			}

			options.onTiming({
				milliseconds: performance.now() - started,
				name: formatter.name,
			})
		}

		const formatted: PluginFile[] = []

		for (const file of files) {
			const target = staged.get(file.path)

			if (target === undefined) {
				formatted.push(file)
				continue
			}

			formatted.push({
				...file,
				content: await readFile(target, 'utf8'),
			})
		}

		return formatted
	} finally {
		await rm(staging, {
			force: true,
			recursive: true,
		})

		// A first run that failed leaves no empty folder behind, the output's new parents included.
		if (created !== undefined) {
			let current = options.output

			while (current.startsWith(created)) {
				const left = await readdir(current).catch(() => undefined)

				if (left?.length !== 0) {
					break
				}

				await rmdir(current)

				if (current === created) {
					break
				}

				current = path.dirname(current)
			}
		}
	}
}
