package com.turystack.molda.runtime

import java.math.BigDecimal
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertSame
import kotlin.test.assertTrue

// The shape the generator writes for a schema with rules.
data class Address(val city: String, val zipCode: String?) : Validatable {
    override fun validate(context: ValidationContext) {
        context.string(city, at = "city", minLength = 2)
        context.string(zipCode, at = "zip_code", pattern = "^[0-9]{5}-[0-9]{3}$")
    }
}

data class Owner(val name: String, val emails: List<String>, val address: Address?, val status: PetStatus) : Validatable {
    override fun validate(context: ValidationContext) {
        context.string(name, at = "name", minLength = 1, maxLength = 5)
        context.array(emails, at = "emails", minItems = 1, uniqueItems = true) { email, segment ->
            string(email, at = segment, format = StringFormat.Email)
        }
        context.nested(address, at = "address")
        context.openEnum(status, at = "status", values = PetStatus.Serializer.known)
    }
}

class ValidationTest {
    private fun issues(block: ValidationContext.() -> Unit): List<ValidationIssue> = ValidationContext().apply(block).issues

    @Test
    fun stringLengthIsTooSmallOrTooBigWithZodParams() {
        assertEquals(
            listOf(ValidationIssue(listOf("name"), "too_small", mapOf("minimum" to "3", "origin" to "string", "inclusive" to "true"))),
            issues { string("ab", at = "name", minLength = 3) },
        )
        assertEquals(
            listOf(ValidationIssue(listOf("name"), "too_big", mapOf("maximum" to "2", "origin" to "string", "inclusive" to "true"))),
            issues { string("abc", at = "name", maxLength = 2) },
        )
        assertEquals(emptyList(), issues { string("abc", at = "name", minLength = 3, maxLength = 3) })
    }

    @Test
    fun aPatternIsUnanchoredAndReportsItself() {
        assertEquals(emptyList(), issues { string("xx123yy", at = "code", pattern = "[0-9]{3}") })
        assertEquals(
            listOf(ValidationIssue(listOf("code"), "invalid_format", mapOf("format" to "regex", "origin" to "string", "pattern" to "^[0-9]{3}$"))),
            issues { string("12a", at = "code", pattern = "^[0-9]{3}$") },
        )
    }

    @Test
    fun everyFormatIsCheckedAndNamedAsZodNamesIt() {
        val cases = listOf(
            Triple(StringFormat.Email, "ana@example.com", "ana@@example"),
            Triple(StringFormat.Uuid, "5f0c2a9e-3b1d-4c8e-9f2a-6d7e8b9c0a1b", "5f0c2a9e-3b1d-4c8e-9f2a"),
            Triple(StringFormat.Uri, "https://tury.dev/a?b=c", "/relative/path"),
            Triple(StringFormat.Date, "2024-02-29", "2023-02-29"),
            Triple(StringFormat.DateTime, "2026-11-22T10:15:30.5Z", "2026-11-22 10:15"),
        )
        val zodNames = mapOf(StringFormat.Email to "email", StringFormat.Uuid to "uuid", StringFormat.Uri to "url", StringFormat.Date to "date", StringFormat.DateTime to "datetime")
        cases.forEach { (format, valid, invalid) ->
            assertEquals(emptyList(), issues { string(valid, at = "value", format = format) }, "$format accepts $valid")
            assertEquals(
                listOf(ValidationIssue(listOf("value"), "invalid_format", mapOf("format" to zodNames.getValue(format), "origin" to "string"))),
                issues { string(invalid, at = "value", format = format) },
                "$format rejects $invalid",
            )
        }
        assertSame(StringFormat.DateTime, StringFormat.fromOpenApiName("date-time"))
        assertEquals(null, StringFormat.fromOpenApiName("ipv4"))
    }

    @Test
    fun numberBoundsAreInclusiveOrExclusive() {
        assertEquals(
            listOf(ValidationIssue(listOf("price"), "too_small", mapOf("minimum" to "1", "origin" to "number", "inclusive" to "true"))),
            issues { number(0.5, at = "price", minimum = 1.0) },
        )
        assertEquals(
            listOf(ValidationIssue(listOf("price"), "too_small", mapOf("minimum" to "0", "origin" to "number", "inclusive" to "false"))),
            issues { number(0.0, at = "price", exclusiveMinimum = 0.0) },
        )
        assertEquals(
            listOf(ValidationIssue(listOf("price"), "too_big", mapOf("maximum" to "99.5", "origin" to "number", "inclusive" to "true"))),
            issues { number(100.0, at = "price", maximum = 99.5) },
        )
        assertEquals(
            listOf(ValidationIssue(listOf("price"), "too_big", mapOf("maximum" to "10", "origin" to "number", "inclusive" to "false"))),
            issues { number(10.0, at = "price", exclusiveMaximum = 10.0) },
        )
        assertEquals(emptyList(), issues { number(1.0, at = "price", minimum = 1.0, maximum = 1.0) })
        assertEquals(
            listOf(ValidationIssue(listOf("price"), "invalid_type", mapOf("expected" to "number"))),
            issues { number(Double.NaN, at = "price") },
        )
    }

    @Test
    fun multipleOfComparesAsDecimals() {
        assertEquals(emptyList(), issues { number(0.3, at = "step", multipleOf = 0.1) })
        assertEquals(emptyList(), issues { number(0.3f, at = "step", multipleOf = 0.1) })
        assertEquals(
            listOf(ValidationIssue(listOf("step"), "not_multiple_of", mapOf("divisor" to "0.25", "origin" to "number"))),
            issues { number(0.3, at = "step", multipleOf = 0.25) },
        )
        assertEquals(
            listOf(ValidationIssue(listOf("count"), "not_multiple_of", mapOf("divisor" to "5", "origin" to "number"))),
            issues { integer(12, at = "count", multipleOf = 5) },
        )
    }

    @Test
    fun decimalsAndIntegersShareTheRules() {
        assertEquals(
            listOf(ValidationIssue(listOf("total"), "too_small", mapOf("minimum" to "0.01", "origin" to "number", "inclusive" to "true"))),
            issues { number(BigDecimal("0.001"), at = "total", minimum = BigDecimal("0.010")) },
        )
        assertEquals(
            listOf(
                ValidationIssue(listOf("age"), "too_small", mapOf("minimum" to "18", "origin" to "number", "inclusive" to "true")),
            ),
            issues { integer(17, at = "age", minimum = 18, maximum = 130) },
        )
        assertEquals(
            listOf(ValidationIssue(listOf("id"), "too_big", mapOf("maximum" to "9007199254740991", "origin" to "number", "inclusive" to "false"))),
            issues { integer(9_007_199_254_740_991L, at = "id", exclusiveMaximum = 9_007_199_254_740_991L) },
        )
    }

    @Test
    fun arraysCheckSizeUniquenessAndEachItem() {
        assertEquals(
            listOf(ValidationIssue(listOf("tags"), "too_small", mapOf("minimum" to "1", "origin" to "array", "inclusive" to "true"))),
            issues { array(emptyList<String>(), at = "tags", minItems = 1) },
        )
        assertEquals(
            listOf(ValidationIssue(listOf("tags"), "too_big", mapOf("maximum" to "1", "origin" to "array", "inclusive" to "true"))),
            issues { array(listOf("a", "b"), at = "tags", maxItems = 1) },
        )
        assertEquals(
            listOf(ValidationIssue(listOf("tags", "2"), "custom", mapOf("origin" to "array", "check" to "unique_items"))),
            issues { array(listOf("a", "b", "a"), at = "tags", uniqueItems = true) },
        )
        assertEquals(
            listOf(ValidationIssue(listOf("tags", "1"), "too_small", mapOf("minimum" to "2", "origin" to "string", "inclusive" to "true"))),
            issues { array(listOf("ok", "x"), at = "tags") { tag, segment -> string(tag, at = segment, minLength = 2) } },
        )
    }

    @Test
    fun mapsCheckEachValueAtItsKey() {
        assertEquals(
            listOf(ValidationIssue(listOf("scores", "bob"), "too_big", mapOf("maximum" to "10", "origin" to "number", "inclusive" to "true"))),
            issues { map(mapOf("ana" to 3, "bob" to 11), at = "scores") { score, segment -> integer(score, at = segment, maximum = 10) } },
        )
    }

    @Test
    fun nullValuesPassEveryRule() {
        assertEquals(
            emptyList(),
            issues {
                string(null, at = "a", minLength = 1, format = StringFormat.Email)
                number(null as Double?, at = "b", minimum = 1.0)
                number(null as BigDecimal?, at = "c", minimum = BigDecimal.ONE)
                integer(null as Long?, at = "d", minimum = 1)
                array(null as List<String>?, at = "e", minItems = 1)
                nested(null, at = "f")
                openEnum(null, at = "g", values = PetStatus.Serializer.known)
            },
        )
    }

    @Test
    fun notNullReportsANullWhereNoneIsAllowed() {
        assertEquals(
            listOf(
                ValidationIssue(listOf("name"), "invalid_type", mapOf("expected" to "string")),
                ValidationIssue(listOf("nick"), "invalid_type", mapOf("expected" to "string")),
            ),
            issues {
                notNull(null, at = "name", expected = "string")
                notNull(Field.Null, at = "nick", expected = "string")
                notNull("Ana", at = "other", expected = "string")
                notNull(Field.Absent, at = "absent", expected = "string")
            },
        )
    }

    @Test
    fun nestedValuesReportTheirFullPath() {
        val owner = Owner(
            name = "Annabel",
            emails = listOf("ana@example.com", "bad", "ana@example.com"),
            address = Address(city = "R", zipCode = "123"),
            status = PetStatus.Unknown("adopted"),
        )
        val result = Validation.safeParse(owner)
        assertIs<ValidationResult.Failure>(result)
        assertEquals(
            listOf(
                ValidationIssue(listOf("name"), "too_big", mapOf("maximum" to "5", "origin" to "string", "inclusive" to "true")),
                ValidationIssue(listOf("emails", "2"), "custom", mapOf("origin" to "array", "check" to "unique_items")),
                ValidationIssue(listOf("emails", "1"), "invalid_format", mapOf("format" to "email", "origin" to "string")),
                ValidationIssue(listOf("address", "city"), "too_small", mapOf("minimum" to "2", "origin" to "string", "inclusive" to "true")),
                ValidationIssue(listOf("address", "zip_code"), "invalid_format", mapOf("format" to "regex", "origin" to "string", "pattern" to "^[0-9]{5}-[0-9]{3}$")),
                ValidationIssue(listOf("status"), "invalid_value", mapOf("values" to "available|pending|sold")),
            ),
            result.issues,
        )
    }

    @Test
    fun parseReturnsAValidValueAndThrowsEveryIssueOtherwise() {
        val valid = Owner("Ana", listOf("ana@example.com"), Address("Rio", "20000-000"), PetStatus.Sold)
        assertSame(valid, Validation.parse(valid))
        assertEquals(ValidationResult.Success(valid), Validation.safeParse(valid))
        val failure = assertFailsWith<ValidationException> { Validation.parse(valid.copy(emails = emptyList())) }
        assertEquals(listOf(ValidationIssue(listOf("emails"), "too_small", mapOf("minimum" to "1", "origin" to "array", "inclusive" to "true"))), failure.issues)
        assertFalse(failure.isUnexpected)
    }

    @Test
    fun theContextTracksItsPathAndCustomIssues() {
        val context = ValidationContext()
        assertTrue(context.isValid)
        context.at("owner") {
            assertEquals(listOf("owner"), path)
            at("pets") { custom("Pick one pet", at = "0") }
        }
        assertEquals(emptyList(), context.path)
        assertEquals(listOf(ValidationIssue(listOf("owner", "pets", "0"), "custom", mapOf("message" to "Pick one pet"))), context.issues)
        assertFalse(context.isValid)
    }

    @Test
    fun issueCodesAreZods() {
        assertEquals(
            listOf("too_small", "too_big", "invalid_format", "invalid_value", "invalid_type", "not_multiple_of", "unrecognized_keys", "custom"),
            listOf(IssueCode.TOO_SMALL, IssueCode.TOO_BIG, IssueCode.INVALID_FORMAT, IssueCode.INVALID_VALUE, IssueCode.INVALID_TYPE, IssueCode.NOT_MULTIPLE_OF, IssueCode.UNRECOGNIZED_KEYS, IssueCode.CUSTOM),
        )
    }
}
