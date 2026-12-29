package com.turystack.molda.runtime

import java.math.BigDecimal
import java.util.concurrent.ConcurrentHashMap

/**
 * Where a validation walks and what it found: the [path] from the root to the value at hand, and every [issues] so
 * far. Generated `validate` bodies are one helper call per constrained property. Every helper's `at` is the step it
 * takes (a property's wire name, an item's index); a null `at` judges the value at the current path itself, as a
 * union's variant or a request body that is a list does. A null value passes every helper
 * (a nullable property is allowed to be null, a required one cannot be by its type), so the rules only judge a value
 * that is there. Swift's `ValidationContext` has the same helpers with the same names.
 */
public class ValidationContext {
    private val segments = ArrayList<String>()
    private val found = ArrayList<ValidationIssue>()

    /** The path from the root to where the walk is now. */
    public val path: List<String> get() = segments.toList()

    /** Every issue found, in the order the walk met them. */
    public val issues: List<ValidationIssue> get() = found.toList()

    /** True while no rule has been broken. */
    public val isValid: Boolean get() = found.isEmpty()

    /** Runs [block] one step deeper, at [segment] (a property's wire name, or an item's index). */
    public inline fun <T> at(segment: String, block: ValidationContext.() -> T): T {
        push(segment)
        try {
            return block()
        } finally {
            pop()
        }
    }

    @PublishedApi
    internal fun push(segment: String) {
        segments.add(segment)
    }

    @PublishedApi
    internal fun pop() {
        segments.removeAt(segments.lastIndex)
    }

    /** Records an issue at the current path, or one step deeper at [at]. */
    public fun addIssue(code: String, params: Map<String, String> = emptyMap(), at: String? = null) {
        val issuePath = if (at == null) path else path + at
        found.add(ValidationIssue(issuePath, code, params))
    }

    /** An issue of the app's own ([IssueCode.CUSTOM]), with its [message]. */
    public fun custom(message: String, at: String? = null): Unit = addIssue(IssueCode.CUSTOM, mapOf("message" to message), at)

    /**
     * [IssueCode.INVALID_TYPE] when [value] is null where the schema allows none, as a [Field.Null] sent for a
     * non-nullable property. [expected] is the schema's type (`string`, `number`, `object`).
     */
    public fun notNull(value: Any?, at: String, expected: String) {
        if (value == null || value == Field.Null) addIssue(IssueCode.INVALID_TYPE, mapOf("expected" to expected), at)
    }

    /**
     * A string's rules: its length in UTF-16 units ([String.length], what Zod's `.length` counts), its [pattern] (the
     * document's, unanchored, as JSON Schema reads it) and its [format].
     */
    public fun string(
        value: String?,
        at: String?,
        minLength: Int? = null,
        maxLength: Int? = null,
        pattern: String? = null,
        format: StringFormat? = null,
    ) {
        if (value == null) return
        if (minLength != null && value.length < minLength) addIssue(IssueCode.TOO_SMALL, bound("minimum", minLength.toString(), "string", true), at)
        if (maxLength != null && value.length > maxLength) addIssue(IssueCode.TOO_BIG, bound("maximum", maxLength.toString(), "string", true), at)
        if (pattern != null && !compiled(pattern).containsMatchIn(value)) {
            addIssue(IssueCode.INVALID_FORMAT, mapOf("format" to "regex", "origin" to "string", "pattern" to pattern), at)
        }
        if (format != null && !format.matches(value)) {
            addIssue(IssueCode.INVALID_FORMAT, mapOf("format" to format.issueName, "origin" to "string"), at)
        }
    }

    /**
     * A `number`'s rules on a [Double]. Bounds and [multipleOf] compare as decimals, so `0.3` is a multiple of `0.1`
     * (in binary floating point it is not).
     */
    public fun number(
        value: Double?,
        at: String?,
        minimum: Double? = null,
        maximum: Double? = null,
        exclusiveMinimum: Double? = null,
        exclusiveMaximum: Double? = null,
        multipleOf: Double? = null,
    ) {
        if (value == null) return
        if (!value.isFinite()) {
            addIssue(IssueCode.INVALID_TYPE, mapOf("expected" to "number"), at)
            return
        }
        number(value.toBigDecimal(), at, minimum?.toBigDecimal(), maximum?.toBigDecimal(), exclusiveMinimum?.toBigDecimal(), exclusiveMaximum?.toBigDecimal(), multipleOf?.toBigDecimal())
    }

    /** A `number` of format `float`, by its decimal text (`0.1f` is `0.1`, not `0.100000001…`). */
    public fun number(
        value: Float?,
        at: String?,
        minimum: Double? = null,
        maximum: Double? = null,
        exclusiveMinimum: Double? = null,
        exclusiveMaximum: Double? = null,
        multipleOf: Double? = null,
    ) {
        number(value?.toString()?.toDouble(), at, minimum, maximum, exclusiveMinimum, exclusiveMaximum, multipleOf)
    }

    /** A `number` of format `decimal`, exactly. */
    public fun number(
        value: BigDecimal?,
        at: String?,
        minimum: BigDecimal? = null,
        maximum: BigDecimal? = null,
        exclusiveMinimum: BigDecimal? = null,
        exclusiveMaximum: BigDecimal? = null,
        multipleOf: BigDecimal? = null,
    ) {
        if (value == null) return
        if (minimum != null && value < minimum) addIssue(IssueCode.TOO_SMALL, bound("minimum", minimum.text(), "number", true), at)
        if (exclusiveMinimum != null && value <= exclusiveMinimum) addIssue(IssueCode.TOO_SMALL, bound("minimum", exclusiveMinimum.text(), "number", false), at)
        if (maximum != null && value > maximum) addIssue(IssueCode.TOO_BIG, bound("maximum", maximum.text(), "number", true), at)
        if (exclusiveMaximum != null && value >= exclusiveMaximum) addIssue(IssueCode.TOO_BIG, bound("maximum", exclusiveMaximum.text(), "number", false), at)
        if (multipleOf != null && multipleOf.signum() != 0 && value.remainder(multipleOf).signum() != 0) {
            addIssue(IssueCode.NOT_MULTIPLE_OF, mapOf("divisor" to multipleOf.text(), "origin" to "number"), at)
        }
    }

    /** An `integer`'s rules (`int64`). */
    public fun integer(
        value: Long?,
        at: String?,
        minimum: Long? = null,
        maximum: Long? = null,
        exclusiveMinimum: Long? = null,
        exclusiveMaximum: Long? = null,
        multipleOf: Long? = null,
    ) {
        if (value == null) return
        number(value.toBigDecimal(), at, minimum?.toBigDecimal(), maximum?.toBigDecimal(), exclusiveMinimum?.toBigDecimal(), exclusiveMaximum?.toBigDecimal(), multipleOf?.toBigDecimal())
    }

    /** An `integer`'s rules (`int32`). */
    public fun integer(
        value: Int?,
        at: String?,
        minimum: Long? = null,
        maximum: Long? = null,
        exclusiveMinimum: Long? = null,
        exclusiveMaximum: Long? = null,
        multipleOf: Long? = null,
    ) {
        integer(value?.toLong(), at, minimum, maximum, exclusiveMinimum, exclusiveMaximum, multipleOf)
    }

    /**
     * An array's rules: its size, its items unique (Zod has no such check: every repeat is one [IssueCode.CUSTOM] with
     * `origin: array` and `check: unique_items`, at the repeated item's index), then [each] item at its index.
     */
    public fun <T> array(
        value: List<T>?,
        at: String?,
        minItems: Int? = null,
        maxItems: Int? = null,
        uniqueItems: Boolean = false,
        each: (ValidationContext.(item: T, segment: String) -> Unit)? = null,
    ) {
        if (value == null) return
        if (minItems != null && value.size < minItems) addIssue(IssueCode.TOO_SMALL, bound("minimum", minItems.toString(), "array", true), at)
        if (maxItems != null && value.size > maxItems) addIssue(IssueCode.TOO_BIG, bound("maximum", maxItems.toString(), "array", true), at)
        if (uniqueItems) {
            val seen = HashSet<T>()
            value.forEachIndexed { index, item ->
                if (!seen.add(item)) within(at) { addIssue(IssueCode.CUSTOM, mapOf("origin" to "array", "check" to "unique_items"), index.toString()) }
            }
        }
        if (each != null) within(at) { value.forEachIndexed { index, item -> each(item, index.toString()) } }
    }

    /** A map's [each] value at its key. */
    public fun <T> map(value: Map<String, T>?, at: String?, each: ValidationContext.(value: T, segment: String) -> Unit) {
        if (value == null) return
        within(at) { value.forEach { (key, item) -> each(item, key) } }
    }

    /** A nested object (or a union variant) validated at [at] by its own rules. */
    public fun nested(value: Validatable?, at: String?) {
        if (value == null) return
        within(at) { value.validate(this) }
    }

    /**
     * An [OpenEnum] sent to the server: its `Unknown` case is [IssueCode.INVALID_VALUE] with the documented [values],
     * joined by `|`.
     * Reading never calls it; an unknown value from the server stays readable.
     */
    public fun <Raw : Any> openEnum(value: OpenEnum<Raw>?, at: String?, values: List<OpenEnum<Raw>>) {
        if (value == null || value.isKnown) return
        addIssue(IssueCode.INVALID_VALUE, mapOf("values" to values.joinToString("|") { it.raw.toString() }), at)
    }

    // One step deeper at [segment], or here when it is null: the value at hand itself (a union's variant, a body).
    private inline fun within(segment: String?, block: ValidationContext.() -> Unit) {
        if (segment == null) block() else at(segment, block)
    }

    private fun compiled(pattern: String): Regex = patterns.getOrPut(pattern) { Regex(pattern) }

    private fun bound(name: String, value: String, origin: String, inclusive: Boolean): Map<String, String> =
        mapOf(name to value, "origin" to origin, "inclusive" to inclusive.toString())

    private fun BigDecimal.text(): String = stripTrailingZeros().toPlainString()

    private companion object {
        // A document's patterns are few and reused on every request: each one compiles once.
        val patterns = ConcurrentHashMap<String, Regex>()
    }
}
