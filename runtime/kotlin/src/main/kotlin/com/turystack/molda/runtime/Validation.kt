package com.turystack.molda.runtime

/** A value that knows its schema's rules. Every generated object and union implements it. */
public interface Validatable {
    /** Adds an issue to [context] for every rule broken, at its path. */
    public fun validate(context: ValidationContext)
}

/** What [Validation.safeParse] found: the value, or every issue it has. */
public sealed interface ValidationResult<out T> {
    /** Every rule holds. */
    public data class Success<out T>(val value: T) : ValidationResult<T>

    /** At least one rule is broken; the issues are in the walk's order. */
    public data class Failure(val issues: List<ValidationIssue>) : ValidationResult<Nothing>
}

/** The issues; empty when the value passed. */
public val ValidationResult<*>.issues: List<ValidationIssue>
    get() = (this as? ValidationResult.Failure)?.issues ?: emptyList()

/** The issues at one field, by its dotted path: what a form shows under that field. Swift's `issues(for:)`. */
public fun ValidationResult<*>.issuesFor(path: String): List<ValidationIssue> = issues.issuesFor(path)

/** Checks a value against its schema, as Zod's `safeParse` and `parse` do. */
public object Validation {
    /** The value when every rule holds, else every issue. Never throws. */
    public fun <T : Validatable> safeParse(value: T): ValidationResult<T> {
        val context = ValidationContext()
        value.validate(context)
        return if (context.isValid) ValidationResult.Success(value) else ValidationResult.Failure(context.issues)
    }

    /** The value when every rule holds; else throws [ValidationException] with every issue. */
    public fun <T : Validatable> parse(value: T): T =
        when (val result = safeParse(value)) {
            is ValidationResult.Success -> result.value
            is ValidationResult.Failure -> throw ValidationException(result.issues)
        }

    /**
     * Zod's `pick(…).safeParse` for a step of a form: only the rules at or under [only] (dotted paths: `listOf("name",
     * "total")` judges `name`, `total` and `total.currency`), the rest of the value left unjudged.
     */
    public fun <T : Validatable> safeParse(value: T, only: List<String>): ValidationResult<T> {
        val issues = when (val result = safeParse(value)) {
            is ValidationResult.Success -> return result
            is ValidationResult.Failure -> result.issues.only(only)
        }
        return if (issues.isEmpty()) ValidationResult.Success(value) else ValidationResult.Failure(issues)
    }

    /** [parse] for the fields [only] names; throws [ValidationException] with their issues. */
    public fun <T : Validatable> parse(value: T, only: List<String>): T =
        when (val result = safeParse(value, only)) {
            is ValidationResult.Success -> result.value
            is ValidationResult.Failure -> throw ValidationException(result.issues)
        }
}
