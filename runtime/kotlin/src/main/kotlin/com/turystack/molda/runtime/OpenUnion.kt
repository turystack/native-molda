package com.turystack.molda.runtime

import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerializationException
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.descriptors.buildClassSerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.JsonDecoder
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonEncoder
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * A `oneOf`/`anyOf` the server may grow. Every generated union is a sealed interface of one case per variant, each
 * wrapping the variant's value, plus an `Unknown(raw)` case, so a variant an old app has never seen decodes instead of
 * failing the whole response:
 *
 * ```kotlin
 * @Serializable(with = Pet.Serializer::class)
 * sealed interface Pet : OpenUnion {
 *     data class Cat(val value: com.acme.Cat) : Pet
 *     data class Dog(val value: com.acme.Dog) : Pet
 *     data class Unknown(override val raw: JsonElement) : Pet, OpenUnionUnknown
 *     override fun toJsonElement(): JsonElement = MoldaJson.encodeToJsonElement(Serializer, this)
 *     object Serializer : OpenUnionSerializer<Pet>("com.acme.Pet", "pet_type", listOf(
 *         UnionVariant<Pet, com.acme.Cat>(listOf("cat"), com.acme.Cat.serializer(), ::Cat) { (it as? Cat)?.value },
 *         UnionVariant<Pet, com.acme.Dog>(listOf("dog"), com.acme.Dog.serializer(), ::Dog) { (it as? Dog)?.value },
 *     ), ::Unknown)
 * }
 * ```
 *
 * Swift's generated unions are the same enum with `case unknown(JSONValue)`.
 */
public interface OpenUnion {
    /** True for a documented variant; false for the `Unknown` case. */
    public val isKnown: Boolean get() = this !is OpenUnionUnknown

    /** The value as on the wire: what a query or path parameter writes ([UrlEncoding.text]). */
    public fun toJsonElement(): JsonElement
}

/** Marks the `Unknown(raw)` case of an [OpenUnion]: a value no documented variant reads, kept as it came. */
public interface OpenUnionUnknown : OpenUnion {
    /** The JSON as it came. */
    public val raw: JsonElement
}

/**
 * One variant of an [OpenUnion]: the [discriminatorValues] that select it (empty when the union has no
 * discriminator), the [serializer] of its value, and how its case wraps ([wrap]) and gives back ([unwrap], null for
 * any other case) that value.
 */
public class UnionVariant<Union : OpenUnion, Value : Any>(
    public val discriminatorValues: List<String>,
    public val serializer: KSerializer<Value>,
    private val wrap: (Value) -> Union,
    private val unwrap: (Union) -> Value?,
) {
    internal fun wrapped(value: Value): Union = wrap(value)

    internal fun unwrapped(union: Union): Value? = unwrap(union)
}

/**
 * The serializer of an [OpenUnion], JSON only. With a [discriminator] (the wire name of the property that tells the
 * variants apart) the value of that property picks the variant; a value no variant lists, or a body without the
 * property, is `Unknown(raw)`, while a listed variant whose body does not read is a decoding error. Without one, the
 * variants are tried in the document's order and the first that reads wins; when none does, the value is
 * `Unknown(raw)`. Every case writes its own value, the unknown one its raw JSON, so a value read from the server goes
 * back unchanged.
 */
public abstract class OpenUnionSerializer<Union : OpenUnion>(
    serialName: String,
    private val discriminator: String?,
    /** The documented variants, in the document's order. */
    public val variants: List<UnionVariant<Union, *>>,
    private val unknown: (JsonElement) -> Union,
) : KSerializer<Union> {
    override val descriptor: SerialDescriptor = buildClassSerialDescriptor(serialName)

    override fun serialize(encoder: Encoder, value: Union) {
        val json = encoder as? JsonEncoder ?: throw SerializationException("${descriptor.serialName} is written as JSON only")
        if (value is OpenUnionUnknown) return json.encodeJsonElement(value.raw)
        for (variant in variants) {
            if (encodeIfMatches(json, variant, value)) return
        }
        throw SerializationException("${descriptor.serialName} has no variant for $value")
    }

    override fun deserialize(decoder: Decoder): Union {
        val json = decoder as? JsonDecoder ?: throw SerializationException("${descriptor.serialName} is read from JSON only")
        val element = json.decodeJsonElement()
        if (discriminator != null) {
            val primitive = (element as? JsonObject)?.get(discriminator) as? JsonPrimitive
            val value = primitive?.takeUnless { it is JsonNull }?.content ?: return unknown(element)
            val variant = variants.firstOrNull { value in it.discriminatorValues } ?: return unknown(element)
            return decode(json, variant, element)
        }
        for (variant in variants) {
            try {
                return decode(json, variant, element)
            } catch (failure: Exception) {
                // This variant does not read it, the next may. kotlinx does not always say so with a
                // SerializationException: a number read from a list fails with an IndexOutOfBoundsException.
                continue
            }
        }
        return unknown(element)
    }

    private fun <Value : Any> encodeIfMatches(encoder: JsonEncoder, variant: UnionVariant<Union, Value>, union: Union): Boolean {
        val value = variant.unwrapped(union) ?: return false
        encoder.encodeSerializableValue(variant.serializer, value)
        return true
    }

    private fun <Value : Any> decode(decoder: JsonDecoder, variant: UnionVariant<Union, Value>, element: JsonElement): Union =
        variant.wrapped(decoder.json.decodeFromJsonElement(variant.serializer, element))
}
