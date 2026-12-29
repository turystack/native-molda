/** What every Kotlin plugin takes; `pluginKotlin` passes the same options to the three. */
export type KotlinPluginOptions = {
	/** The package every generated file declares: `com.acme.customer.api`. */
	packageName: string
	/**
	 * The source root the files go under, relative to the config's
	 * `output.path` (`android/src/main/kotlin`); each file lands at
	 * `<output>/<package path>/<Name>.kt`. Defaults to the output itself.
	 */
	output?: string
	/**
	 * The client facade's class name. Defaults to the document title in
	 * PascalCase plus `Api`: `Acme · console` → `AcmeConsoleApi`.
	 */
	facade?: string
	/**
	 * Wires validation into the types and the client: every object and union
	 * implements `Validatable`, delegating to the rules `pluginKotlinValidation`
	 * writes, and the client checks a body before sending it when
	 * `ClientConfiguration.validateRequests` is on. `pluginKotlin` sets it;
	 * listing `pluginKotlinTypes` alone leaves it off, and listing
	 * `pluginKotlinValidation` needs it on in the types plugin.
	 */
	validation?: boolean
	/**
	 * `pluginKotlin` only: whether it also writes the server-state helpers of
	 * `pluginKotlinQuery` (`api.role.getConsoleRolesQuery(page = …)`), which
	 * need the `molda-query` artifact. Defaults to true.
	 */
	query?: boolean
	/**
	 * `pluginKotlin` only: whether it also writes the options of
	 * `pluginKotlinNativeUI` (`OrderStatus.options`, the values of every enum
	 * as native-ui picker options). Defaults to false.
	 */
	nativeUI?: boolean
	/**
	 * `pluginKotlin` only: whether it also writes the words of
	 * `pluginKotlinNativeI18n` (`order.status.label`, `issue.message`), which
	 * read native-i18n's `TuryWords`, so the package depends on native-i18n's
	 * `nativei18n` module and the app passes no words map. Defaults to false:
	 * without it the package never imports native-i18n.
	 */
	nativeI18n?: boolean
}
