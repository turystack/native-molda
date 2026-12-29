#!/usr/bin/env node
import path from 'node:path'
import { parseArgs } from 'node:util'

import { describeTimings, generate } from '@/generate.js'

const USAGE = `Usage: native-molda generate [--config <file>]

Generates every plugin declared in native-molda.config.ts (or the file given), then
prints what it wrote and how long each phase took.`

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

	if (positionals[0] !== 'generate' || positionals.length > 1) {
		console.error(USAGE)
		process.exitCode = 1
		return
	}

	const result = await generate(undefined, {
		workingDirectory: process.cwd(),
		...(values.config
			? {
					configFile: values.config,
				}
			: {}),
	})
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

main().catch((error: unknown) => {
	console.error(`✗ ${error instanceof Error ? error.message : String(error)}`)
	process.exitCode = 1
})
