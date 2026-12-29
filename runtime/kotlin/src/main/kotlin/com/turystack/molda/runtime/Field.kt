package com.turystack.molda.runtime

import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.descriptors.nullable
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder

/**
 * A PATCH field, where leaving a key out and sending `null` mean different things: [Absent] keeps what the server
 * has, [Null] clears it, [Value] sets it. Swift's `Field<T>` has the same three cases.
 *
 * A generated body declares each one with [Absent] as default and `@EncodeDefault(NEVER)`, so an absent field writes
 * no key whatever the [kotlinx.serialization.json.Json] in use, and a missing key reads back as [Absent]:
 *
 * ```kotlin
 * @Serializable
 * data class UpdatePetBody(
 *     @EncodeDefault(EncodeDefault.Mode.NEVER) @SerialName("nick_name") val nickName: Field<String> = Field.Absent,
 * )
 * ```
 */
@Serializable(with = FieldSerializer::class)
public sealed interface Field<out T> {
    /** No key on the wire: the server keeps its value. */
    public data object Absent : Field<Nothing>

    /** `null` on the wire: the server clears the value. */
    public data object Null : Field<Nothing>

    /** The value on the wire. */
    public data class Value<out T>(val value: T) : Field<T>

    public companion object {
        /** [Value] for a value, [Null] for null: a nullable value that is always sent. */
        public fun <T : Any> of(value: T?): Field<T> = if (value == null) Null else Value(value)
    }
}

/** The value of a [Field.Value]; null for [Field.Null] and [Field.Absent]. */
public fun <T> Field<T>.valueOrNull(): T? = (this as? Field.Value<T>)?.value

/** True unless the field is [Field.Absent]. */
public val Field<*>.isPresent: Boolean get() = this !is Field.Absent

/**
 * The serializer of [Field]: `null` reads as [Field.Null], anything else as [Field.Value]; a missing key never reaches
 * it (the property's default, [Field.Absent], stands). [Field.Absent] can only be left out by its property, so when it
 * is written anyway it writes `null`, the closest the wire has.
 */
public class FieldSerializer<T>(private val valueSerializer: KSerializer<T>) : KSerializer<Field<T>> {
    override val descriptor: SerialDescriptor = valueSerializer.descriptor.nullable

    override fun serialize(encoder: Encoder, value: Field<T>) {
        when (value) {
            is Field.Value -> encoder.encodeSerializableValue(valueSerializer, value.value)
            Field.Null, Field.Absent -> encoder.encodeNull()
        }
    }

    override fun deserialize(decoder: Decoder): Field<T> =
        if (decoder.decodeNotNullMark()) Field.Value(decoder.decodeSerializableValue(valueSerializer))
        else decoder.decodeNull().let { Field.Null }
}
