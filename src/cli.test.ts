import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from 'vitest'

const ROOT = path.resolve(import.meta.dirname, '..')
const JITI = path.join(ROOT, 'node_modules/.bin/jiti')
const CLI = path.join(ROOT, 'src/cli.ts')

let directory: string

/** Runs `src/cli.ts` as a separate process, the `@/` alias resolved by jiti. */
function molda(workingDirectory: string, ...args: string[]) {
	const result = spawnSync(
		JITI,
		[
			CLI,
			...args,
		],
		{
			cwd: workingDirectory,
			encoding: 'utf8',
			env: {
				...process.env,
				JITI_ALIAS: JSON.stringify({
					'@': path.join(ROOT, 'src'),
				}),
			},
		},
	)

	return {
		output: `${result.stdout}${result.stderr}`,
		status: result.status,
	}
}

beforeAll(async () => {
	directory = await mkdtemp(path.join(tmpdir(), 'molda-cli-'))
	await writeFile(
		path.join(directory, 'native-molda.config.mjs'),
		`export default {
	input: { path: ${JSON.stringify(path.join(ROOT, 'fixtures/cats.yaml'))} },
	output: { path: './generated' },
	plugins: [{ name: 'names', generate: (document) => [{ path: 'Names.swift', content: document.schemas.map((schema) => schema.name).join('\\n') }] }],
}
`,
	)
	await mkdir(path.join(directory, 'broken'))
	await writeFile(
		path.join(directory, 'broken/native-molda.config.mjs'),
		`export default { input: { path: './missing.yaml' }, output: { path: './generated' }, plugins: [] }\n`,
	)
})

afterAll(async () => {
	await rm(directory, {
		force: true,
		recursive: true,
	})
})

describe('native-molda generate', () => {
	it('generates and exits 0', async () => {
		const result = molda(directory, 'generate')

		expect(result.status).toBe(0)
		expect(result.output).toContain(
			'✓ 2 operations, 5 schemas → 1 file in generated',
		)
		// The time of each phase, the config file's included, on the line after the summary.
		expect(result.output.split('\n')[1]).toMatch(
			/^ {2}config [\d.]+ ms · parse [\d.]+ ms · model [\d.]+ ms · names [\d.]+ ms · write [\d.]+ ms · total [\d.]+ ms$/,
		)
		expect(
			await readFile(path.join(directory, 'generated/Names.swift'), 'utf8'),
		).toContain('DogBreed')
	})

	it('takes --config, relative paths resolving from the config file', () => {
		const result = molda(
			ROOT,
			'generate',
			'--config',
			path.join(directory, 'native-molda.config.mjs'),
		)

		expect(result.status).toBe(0)
	})

	it('exits 1 with the error message on failure', () => {
		const failing = molda(path.join(directory, 'broken'), 'generate')

		expect(failing.status).toBe(1)
		expect(failing.output).toContain('✗ Could not read')
		expect(failing.output).toContain('missing.yaml')
	})

	it('exits 1 with the usage for an unknown command or option, and 0 for --help', () => {
		const unknownCommand = molda(directory, 'build')
		const unknownOption = molda(directory, 'generate', '--watch')
		const help = molda(directory, '--help')

		expect(unknownCommand.status).toBe(1)
		expect(unknownCommand.output).toContain('Usage: native-molda generate')
		expect(unknownOption.status).toBe(1)
		expect(unknownOption.output).toContain("Unknown option '--watch'")
		expect(help.status).toBe(0)
		expect(help.output).toContain('Usage: native-molda generate')
	})
})

describe('the command, called in this process', () => {
	const printed: string[] = []
	const refused: string[] = []

	beforeEach(() => {
		printed.length = 0
		refused.length = 0
		vi.resetModules()
		vi.spyOn(console, 'log').mockImplementation((line) => {
			printed.push(line)
		})
		vi.spyOn(console, 'error').mockImplementation((line) => {
			refused.push(line)
		})
	})

	afterEach(() => {
		process.exitCode = undefined
		vi.restoreAllMocks()
	})

	/** Runs the command with `args` until it prints, and answers its exit code. */
	async function run(workingDirectory: string, ...args: string[]) {
		vi.spyOn(process, 'cwd').mockReturnValue(workingDirectory)
		vi.spyOn(process, 'argv', 'get').mockReturnValue([
			'node',
			'native-molda',
			...args,
		])
		await import('@/cli.js')
		await vi.waitFor(() => {
			expect(printed.length + refused.length).toBeGreaterThan(0)
		})

		return process.exitCode ?? 0
	}

	it('says what it wrote, where and in how long', async () => {
		expect(await run(directory, 'generate')).toBe(0)
		expect(printed).toEqual([
			'✓ 2 operations, 5 schemas → 1 file in generated',
			expect.stringMatching(/^ {2}config .* · total [\d.]+ ms$/),
		])
	})

	it('reads the config it is given, the output told from where it runs', async () => {
		expect(
			await run(
				path.join(directory, 'generated'),
				'generate',
				'-c',
				path.join(directory, 'native-molda.config.mjs'),
			),
		).toBe(0)
		expect(printed[0]).toBe('✓ 2 operations, 5 schemas → 1 file in .')
	})

	it('prints the usage: asked for, and as a refusal of any other command', async () => {
		expect(await run(directory, '-h')).toBe(0)
		expect(printed[0]).toContain('Usage: native-molda generate')

		vi.resetModules()
		printed.length = 0

		expect(await run(directory, 'generate', 'twice')).toBe(1)
		expect(printed).toEqual([])
		expect(refused[0]).toContain('Usage: native-molda generate')
	})

	it('ends with the reason when it cannot generate', async () => {
		expect(await run(path.join(directory, 'broken'), 'generate')).toBe(1)
		expect(refused[0]).toMatch(/^✗ Could not read .*missing\.yaml/)
	})

	it('checks without writing: silent about what is up to date, and names the rest', async () => {
		await run(directory, 'generate')
		vi.resetModules()
		printed.length = 0

		expect(await run(directory, 'check')).toBe(0)
		expect(printed).toEqual([
			'✓ every generated file is up to date',
		])

		await writeFile(path.join(directory, 'generated/Names.swift'), 'by hand')
		vi.resetModules()
		printed.length = 0

		expect(await run(directory, 'check')).toBe(1)
		expect(refused).toEqual([
			'✗ 1 generated file out of date; run native-molda generate:\n  generated/Names.swift',
		])
		expect(
			await readFile(path.join(directory, 'generated/Names.swift'), 'utf8'),
		).toBe('by hand')
	})
})
