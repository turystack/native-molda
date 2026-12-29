#!/usr/bin/env node
import path from 'node:path'
import { parseArgs } from 'node:util'

import { describeTimings } from '@/generate.js'
import { generateAll, staleFiles } from '@/generate-all.js'

const USAGE = `Usage: native-molda generate [--config <file>]
       native-molda check [--config <file>]

generate runs every config of native-molda.config.ts (or the file given), then
prints what each one wrote and how long each phase took.
check writes nothing: it exits 1 when a generated file is out of date, naming it.`

/** How many stale files are named; the count tells the rest. */
const SHOWN = 20

function count(amount: number, noun: string): string {
	return `${amount} ${noun}${amount === 1 ? '' : 's'}`
}

async function main(): Promise<void> {
	const { positionals, values } = parseArgs({
		allowPositionals: true,
		options: {
			config: {
				short: 'c',
				type: 'string',
			},
			help: {
				short: 'h',
				type: 'boolean',
			},
		},
	})

	if (values.help) {
		console.log(USAGE)
		return
	}

	const [command] = positionals
	const isKnown = command === 'generate' || command === 'check'

	if (!isKnown || positionals.length > 1) {
		console.error(USAGE)
		process.exitCode = 1
		return
	}

	const options = {
		workingDirectory: process.cwd(),
		...(values.config
			? {
					configFile: values.config,
				}
			: {}),
	}

	if (command === 'check') {
		const stale = await staleFiles(undefined, options)

		if (stale.length === 0) {
			console.log('✓ every generated file is up to date')
			return
		}

		console.error(
			[
				`✗ ${count(stale.length, 'generated file')} out of date; run native-molda generate:`,
				...stale.slice(0, SHOWN).map((file) => `  ${file}`),
			].join('\n'),
		)
		process.exitCode = 1
		return
	}

	for (const result of await generateAll(undefined, options)) {
		const relativeOutput = path.relative(process.cwd(), result.output)
		const counts = [
			count(result.document.operations.length, 'operation'),
			count(result.document.schemas.length, 'schema'),
		].join(', ')

		console.log(
			`✓ ${counts} → ${count(result.files.length, 'file')} in ${relativeOutput || '.'}`,
		)
		console.log(`  ${describeTimings(result)}`)
	}
}

main().catch((error: unknown) => {
	console.error(`✗ ${error instanceof Error ? error.message : String(error)}`)
	process.exitCode = 1
})
