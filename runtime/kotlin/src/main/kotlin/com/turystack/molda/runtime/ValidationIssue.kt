package com.turystack.molda.runtime

/**
 * One rule a value broke, in Zod 4's terms so a screen maps it the same way the web does: [path] from the root
 * (`["owner", "emails", "0"]`), [code] from [IssueCode], [params] as Zod names them (`minimum`, `origin`, `inclusive`
 * for [IssueCode.TOO_SMALL]), every value as text. Swift's `ValidationIssue` carries the same three fields.
 */
public data class ValidationIssue(
    val path: List<String>,
    val code: String,
    val params: Map<String, String> = emptyMap(),
) {
    /** The path joined by dots, as the Turystack error body writes it: `pets.0.name`. */
    public val dottedPath: String get() = path.joinToString(".")

    /**
     * The key of the issue's words, the one react-i18n's `transfer.rowError(code)` reads, so the web's words serve the
     * app too: the code itself (`too_small`, `too_big`, `invalid_type`, `invalid_value`, `not_multiple_of`); for
     * `invalid_format`, its format's own key (`invalid_email`, `invalid_url`, `invalid_uuid`, `invalid_date`,
     * `invalid_datetime`), else `invalid_format` (a `regex`); `invalid` for any other code (`custom`,
     * `unrecognized_keys`). react-i18n's words take no params; [params] stays on the issue for words of the app's
     * own that do (`{minimum}`). Not part of equality: it follows from [code] and [params].
     */
    public val messageKey: String get() = messageKey(code, params)

    public companion object {
        /** [messageKey] of an issue with this [code] and [params]. */
        public fun messageKey(code: String, params: Map<String, String>): String =
            when (code) {
                IssueCode.TOO_SMALL, IssueCode.TOO_BIG, IssueCode.INVALID_TYPE, IssueCode.INVALID_VALUE, IssueCode.NOT_MULTIPLE_OF -> code
                IssueCode.INVALID_FORMAT ->
                    when (params["format"]) {
                        "email" -> "invalid_email"
                        "url" -> "invalid_url"
                        "uuid" -> "invalid_uuid"
                        "date" -> "invalid_date"
                        "datetime" -> "invalid_datetime"
                        else -> IssueCode.INVALID_FORMAT
                    }
                else -> "invalid"
            }
    }
}

/**
 * The issues whose dotted path is [path] exactly, in order: what a form shows under that field (`"name"`,
 * `"total.currency"`, `"lines.0.sku"`; `""` is the value itself). Swift's `issues(for:)`.
 */
public fun List<ValidationIssue>.issuesFor(path: String): List<ValidationIssue> = filter { it.dottedPath == path }

/** Every issue under its dotted path, for binding a whole form at once. */
public val List<ValidationIssue>.byField: Map<String, List<ValidationIssue>> get() = groupBy { it.dottedPath }

/** The issues at or under one of [paths] (dotted): `"total"` keeps `total` and `total.currency`, never `totalCount`. */
public fun List<ValidationIssue>.only(paths: List<String>): List<ValidationIssue> =
    filter { issue -> paths.any { issue.dottedPath == it || it.isEmpty() || issue.dottedPath.startsWith("$it.") } }

/** Zod 4's issue codes, the only ones a [ValidationIssue] carries. */
public object IssueCode {
    /** Under a minimum: `minimum`, `origin` (`string`, `number`, `array`), `inclusive`. */
    public const val TOO_SMALL: String = "too_small"

    /** Over a maximum: `maximum`, `origin`, `inclusive`. */
    public const val TOO_BIG: String = "too_big"

    /** A string that is not in its format: `format` (`email`, `uuid`, `url`, `date`, `datetime`, `regex`), and `pattern` for `regex`. */
    public const val INVALID_FORMAT: String = "invalid_format"

    /** A value outside its list: `values`, joined by `|`. */
    public const val INVALID_VALUE: String = "invalid_value"

    /** A value of the wrong type, `null` where none is allowed included: `expected`. */
    public const val INVALID_TYPE: String = "invalid_type"

    /** A number that is not a multiple of `divisor`. */
    public const val NOT_MULTIPLE_OF: String = "not_multiple_of"

    /** Keys the schema does not have: `keys`, joined by `|`. */
    public const val UNRECOGNIZED_KEYS: String = "unrecognized_keys"

    /** A rule of the app's own (`message`, when it has one), or a repeat in unique items (`origin: array`, `check: unique_items`). */
    public const val CUSTOM: String = "custom"
}
