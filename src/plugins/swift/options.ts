import { isIdentifier, isReservedWord } from './naming.js'

export type PluginSwiftOptions = {
	/**
	 * The Swift module: every file lands in `<output>/<module>/`. A Swift
	 * identifier: `CustomerApi`.
	 */
	module: string
	/** The folder, relative to the config's output root, that holds the module folder. Defaults to the root itself. */
	output?: string
	/**
	 * The client facade's type name: `public struct <facade>`. Defaults to the
	 * model's `facadeName` (the document title in PascalCase plus `Api`), the
	 * same name the Kotlin facade takes.
	 */
	facade?: string
	/**
	 * `pluginSwift` only: whether it also writes the server-state helpers of
	 * `pluginSwiftQuery` (`api.role.getConsoleRolesQuery(page:)`), which need
	 * the `MoldaQuery` product. Defaults to true.
	 */
	query?: boolean
	/**
	 * `pluginSwift` only: whether it also writes the options of
	 * `pluginSwiftNativeUI` (`OrderStatus.options`, the values of every enum
	 * as native-ui picker options). Defaults to false.
	 */
	nativeUI?: boolean
	/**
	 * `pluginSwift` only: whether it also writes the words of
	 * `pluginSwiftNativeI18n` (`order.status.label`, `issue.message`), which
	 * read native-i18n's `TuryWords`, so the module imports `NativeI18n` and
	 * the app passes no words map. Defaults to false: without it the module
	 * never imports native-i18n.
	 */
	nativeI18n?: boolean
}

export type PluginSwiftClientOptions = PluginSwiftOptions & {
	/**
	 * Whether `pluginSwiftValidation` runs beside the client, so every request
	 * body is checked before it is sent when `validateRequests` is on. Defaults
	 * to false, so the client compiles alone (a struct body is still checked
	 * through its own `Validatable`, when one exists); `pluginSwift` runs both
	 * and sets it.
	 */
	validation?: boolean
}

export type ResolvedSwiftOptions = {
	module: string
	/** The facade option, checked; `undefined` takes the model's `facadeName`. */
	facade: string | undefined
	/** `<output>/<module>`, `/`-separated, no leading or trailing slash. */
	directory: string
}

/** Checks the options and works out the module's folder. */
export function resolveSwiftOptions(
	options: PluginSwiftOptions,
	plugin: string,
): ResolvedSwiftOptions {
	const module = options?.module

	if (
		typeof module !== 'string' ||
		!isIdentifier(module) ||
		isReservedWord(module)
	) {
		throw new Error(
			`${plugin}: module must be a Swift identifier such as "CustomerApi", got ${JSON.stringify(module)}`,
		)
	}

	const facade = options.facade

	if (
		facade !== undefined &&
		(typeof facade !== 'string' ||
			!isIdentifier(facade) ||
			isReservedWord(facade))
	) {
		throw new Error(
			`${plugin}: facade must be a Swift identifier such as "CustomerApi", got ${JSON.stringify(facade)}`,
		)
	}

	const output = (options.output ?? '')
		.replaceAll('\\', '/')
		.replace(/^\.\/?/, '')
		.replace(/^\/+|\/+$/g, '')

	return {
		directory: output === '' ? module : `${output}/${module}`,
		facade,
		module,
	}
}
