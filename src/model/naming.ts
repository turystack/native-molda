function lowerFirst(word: string): string {
	const run = /^[A-Z]+/.exec(word)?.[0] ?? ''

	if (run.length === word.length) {
		return word.toLowerCase()
	}

	if (run.length <= 1) {
		return word.charAt(0).toLowerCase() + word.slice(1)
	}

	// `HTTPStatus` → `httpStatus`: the last capital of the run opens the next word.
	const runEndsBeforeLowercase = /[a-z]/.test(word.charAt(run.length))
	const keep = runEndsBeforeLowercase ? run.length - 1 : run.length

	return word.slice(0, keep).toLowerCase() + word.slice(keep)
}

function upperFirst(word: string): string {
	return word.charAt(0).toUpperCase() + word.slice(1)
}

function words(value: string): string[] {
	return value.split(/[^A-Za-z0-9]+/).filter(Boolean)
}

/**
 * `birth_date` → `birthDate`, `user-profile` → `userProfile`, `HTTPStatus` →
 * `httpStatus`. Words are kept whole: nothing is abbreviated. A name that
 * would open with a digit gets a leading `_`, so it stays an identifier on
 * every platform; an empty result means the value has no letter or digit.
 */
export function camelCase(value: string): string {
	const joined = words(value)
		.map((word, index) => (index === 0 ? lowerFirst(word) : upperFirst(word)))
		.join('')
	const opensWithDigit = /^[0-9]/.test(joined)

	return opensWithDigit ? `_${joined}` : joined
}

/** `pet_type` → `PetType`, `Pet` → `Pet`, `getConsoleRoles` → `GetConsoleRoles`. */
export function pascalCase(value: string): string {
	const joined = words(value).map(upperFirst).join('')
	const opensWithDigit = /^[0-9]/.test(joined)

	return opensWithDigit ? `_${joined}` : joined
}

/** `post` + `/pets/{pet_id}:resend` → `post_pets_pet_id_resend`. */
export function operationIdFromPath(method: string, path: string): string {
	return [
		method,
		...words(path),
	].join('_')
}

/** Escapes a JSON pointer token: `/pets/{id}` → `~1pets~1{id}`. */
export function pointerToken(value: string): string {
	return value.replaceAll('~', '~0').replaceAll('/', '~1')
}

/** Reads a JSON pointer token back: `~1pets~1{id}` → `/pets/{id}`. */
export function unescapePointerToken(value: string): string {
	return value.replaceAll('~1', '/').replaceAll('~0', '~')
}
