// The fixtures every end-to-end gate generates, in one place: the Swift gate, the Kotlin gate and
// the parity gate read this list, so a fixture added here is built, tested and compared on both
// platforms. `only` marks a platform's own fixture: its gate builds and tests it, and the parity
// gate still generates it for both platforms and compares their surfaces.
//
// - `file`: relative to molda/.
// - `module`: the Swift module (`e2e/swift/.work/Generated/<module>`).
// - `kotlinPackage`: the last segment of the Kotlin package (`com.turystack.molda.e2e.<name>`).
// - `facade`: the facade option both platforms get; without it, both take the model's
//   `facadeName` (the title in PascalCase plus `Api`).
export const FIXTURES = [
	{
		file: 'fixtures/cats.yaml',
		kotlinPackage: 'cats',
		module: 'Cats',
	},
	{
		facade: 'PetstoreApi',
		file: 'fixtures/petstore.yaml',
		kotlinPackage: 'petstore',
		module: 'Petstore',
	},
	{
		file: 'fixtures/edge-cases.yaml',
		kotlinPackage: 'edgecases',
		module: 'EdgeCases',
	},
	{
		file: 'fixtures/turystack-console.json',
		kotlinPackage: 'console',
		module: 'TurystackConsole',
	},
	{
		file: 'fixtures/parity.yaml',
		kotlinPackage: 'parity',
		module: 'Parity',
	},
	{
		file: 'e2e/swift/Fixtures/swift-names.yaml',
		kotlinPackage: 'swiftnames',
		module: 'SwiftNames',
		only: 'swift',
	},
	{
		file: 'e2e/kotlin/fixtures/request-shapes.yaml',
		kotlinPackage: 'requestshapes',
		module: 'RequestShapes',
		only: 'kotlin',
	},
]

/** The fixtures a platform's own gate builds and tests. */
export function fixturesFor(platform) {
	return FIXTURES.filter((fixture) => fixture.only === undefined || fixture.only === platform)
}

/**
 * How long one fixture may take to generate, every phase together, before the Swift or the Kotlin gate fails without
 * building: 10 s, about fifty times what the biggest fixture (turystack-console.json) takes on the author's machine,
 * so only a real slowdown trips it. `MOLDA_GENERATION_BUDGET_MILLISECONDS` replaces it for one run (a negative control
 * sets it to 1).
 */
export const GENERATION_BUDGET_MILLISECONDS = 10_000

/** The budget this run holds the fixtures to. */
export function generationBudget() {
	const given = Number(process.env.MOLDA_GENERATION_BUDGET_MILLISECONDS)

	return Number.isFinite(given) && given > 0 ? given : GENERATION_BUDGET_MILLISECONDS
}

/**
 * Writes each fixture's timings (`generate`'s `timings` and `milliseconds`) to `<work>/generation-times.json`, prints one
 * line per fixture, and returns the fixtures over the budget, so the gate can fail before it builds.
 */
export async function recordGenerationTimes(work, platform, results) {
	const { writeFile } = await import('node:fs/promises')
	const { default: path } = await import('node:path')
	const budget = generationBudget()
	const file = path.join(work, 'generation-times.json')

	await writeFile(file, `${JSON.stringify({ platform, budgetMilliseconds: budget, fixtures: results }, null, 2)}\n`)

	for (const result of results) {
		const phases = result.timings.map((timing) => `${timing.name} ${timing.milliseconds.toFixed(1)}`).join(', ')

		console.log(`generation time ${result.fixture}: ${result.milliseconds.toFixed(1)} ms (${phases})`)
	}

	const over = results.filter((result) => result.milliseconds > budget)

	console.log(
		over.length === 0
			? `generation times in ${path.relative(process.cwd(), file) || file}: every fixture within ${budget} ms`
			: `generation over the ${budget} ms budget: ${over.map((result) => `${result.fixture} ${result.milliseconds.toFixed(1)} ms`).join(', ')}`,
	)

	return over
}
