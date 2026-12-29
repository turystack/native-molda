package com.turystack.molda.query

import com.turystack.molda.runtime.Field
import com.turystack.molda.runtime.UrlEncoding

/**
 * What a cached answer is filed under: a [path] naming the read and the [parameters] it was asked with, written the way
 * the request writes them.
 *
 * ```kotlin
 * QueryKey(listOf("role", "listRoles"), mapOf("cursor" to cursor, "limit" to 20))   // role/listRoles?limit=20
 * QueryKey("role")                                                                  // every read of the tag
 * ```
 *
 * The generator writes `[<tag identifier>, <operation name>]` as the path, so a shorter path is a prefix that names a
 * tag's reads (`invalidate(QueryKey("role"))`). A parameter is kept as its text ([UrlEncoding.text]: a number in
 * plain digits, a date-time in UTC with milliseconds, an open enum by its raw value), a list one text per element in
 * its order, [Field.Null] as `"null"`; `null` and [Field.Absent] are left out, as the request leaves them out. Two reads
 * that put the same text on the wire are one key. Swift's `QueryKey` follows the same rules.
 */
public class QueryKey(path: List<String>, parameters: Map<String, Any?> = emptyMap()) {
    /** A key, or a prefix, with no parameters: `QueryKey("role")`, `QueryKey("role", "listRoles")`. */
    public constructor(vararg path: String) : this(path.toList())

    /** The read's name, from the widest group in: `["role", "listRoles"]`. */
    public val path: List<String> = path.toList()

    /** Each parameter's text, one entry per list element. */
    public val parameters: Map<String, List<String>> =
        parameters.mapNotNull { (name, value) -> texts(value)?.let { name to it } }.toMap()

    /** The same key one segment longer: an infinite read files its pages under `key.appending("infinite")`. */
    public fun appending(segment: String): QueryKey = QueryKey(path + segment, parameters)

    /** Whether [key] falls under this prefix: this path opens [key]'s, and every parameter given here has the same text there. */
    public fun matches(key: QueryKey): Boolean =
        key.path.size >= path.size && key.path.subList(0, path.size) == path &&
            parameters.all { (name, texts) -> key.parameters[name] == texts }

    /** `role/listRoles?limit=20&status=active&status=invited`: names sorted, a list repeated. */
    public val description: String
        get() {
            val query = parameters.keys.sorted().flatMap { name -> parameters.getValue(name).map { "$name=$it" } }
            return path.joinToString("/") + if (query.isEmpty()) "" else "?" + query.joinToString("&")
        }

    override fun equals(other: Any?): Boolean = other is QueryKey && other.path == path && other.parameters == parameters

    override fun hashCode(): Int = 31 * path.hashCode() + parameters.hashCode()

    override fun toString(): String = description

    private companion object {
        fun texts(value: Any?): List<String>? =
            when (value) {
                null, Field.Absent -> null
                Field.Null -> listOf("null")
                is Field.Value<*> -> texts(value.value)
                is Collection<*> -> value.map { element -> element?.let { texts(it)?.firstOrNull() } ?: "null" }
                else -> listOf(UrlEncoding.text(value))
            }
    }
}
