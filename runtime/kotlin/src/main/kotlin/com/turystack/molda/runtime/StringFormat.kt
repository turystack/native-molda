package com.turystack.molda.runtime

import kotlinx.datetime.LocalDate
import java.net.URI

/**
 * The string formats [ValidationContext.string] checks, by their OpenAPI name; [issueName] is the `format` an issue
 * reports, Zod 4's (`uri` is Zod's `url`, `date-time` its `datetime`). The tests: Zod's email pattern, Zod's strict
 * RFC 9562 UUID (versions 1 to 8 with the RFC variant, or the nil and max UUIDs), an absolute URI, a real ISO calendar
 * date, an RFC 3339 date-time read by [DateTimeFormat] (with or without fractional seconds, `Z` or an offset).
 */
public enum class StringFormat(
    /** As in the OpenAPI document. */
    public val openApiName: String,
    /** As in the issue's `format`, Zod's name. */
    public val issueName: String,
) {
    Email("email", "email"),
    Uuid("uuid", "uuid"),
    Uri("uri", "url"),
    Date("date", "date"),
    DateTime("date-time", "datetime"),
    ;

    /** True when [text] is in this format. */
    public fun matches(text: String): Boolean =
        when (this) {
            Email -> EMAIL.matches(text)
            Uuid -> UUID.matches(text)
            Uri -> runCatching { URI(text) }.getOrNull()?.let { it.isAbsolute && !it.scheme.isNullOrEmpty() } ?: false
            Date -> DATE.matches(text) && runCatching { LocalDate.parse(text) }.isSuccess
            DateTime -> DateTimeFormat.parse(text) != null
        }

    public companion object {
        /** The format named [openApiName] in the document, or null for one this runtime does not check. */
        public fun fromOpenApiName(openApiName: String): StringFormat? = entries.firstOrNull { it.openApiName == openApiName }

        // Zod 4's email pattern.
        private val EMAIL = Regex("^(?!\\.)(?!.*\\.\\.)([A-Za-z0-9_'+\\-.]*)[A-Za-z0-9_+-]@([A-Za-z0-9][A-Za-z0-9\\-]*\\.)+[A-Za-z]{2,}$")

        // Zod 4's z.uuid(): RFC 9562 versions 1 to 8 and the RFC variant (8, 9, a, b), plus the nil and max UUIDs.
        private val UUID =
            Regex("^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$")

        private val DATE = Regex("^\\d{4}-\\d{2}-\\d{2}$")
    }
}
