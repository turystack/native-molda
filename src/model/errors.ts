/** One reason the document cannot become a model, with the places it concerns. */
export type MoldaModelProblem = {
	message: string
	/** JSON pointers into the document: `#/components/schemas/Dog/properties/breed`. Two for a collision. */
	locations: string[]
}

/** Raised when the document cannot become a `MoldaDocument`; lists every problem at once. */
export class MoldaModelError extends Error {
	readonly problems: MoldaModelProblem[]

	constructor(problems: MoldaModelProblem[]) {
		super(
			`The OpenAPI document cannot become a Molda model:\n${problems.map((problem) => `  - ${problem.message}`).join('\n')}`,
		)
		this.name = 'MoldaModelError'
		this.problems = problems
	}
}
