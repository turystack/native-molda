package com.turystack.molda.runtime

import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerializationException
import kotlinx.serialization.descriptors.PrimitiveKind
import kotlinx.serialization.descriptors.PrimitiveSerialDescriptor
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.JsonDecoder
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.longOrNull

/**
 * An enum the server may grow. Every generated enum is a sealed interface of one object per documented value plus an
 * `Unknown(raw)` case, so a value an old app has never seen decodes instead of failing the whole response:
 *
 * ```kotlin
 * @Serializable(with = PetStatus.Serializer::class)
 * sealed interface PetStatus : OpenEnum<String> {
 *     data object Available : PetStatus { override val raw = "available"; override val labelKey = "pet.enums.PetStatus.available" }
 *     data object Sold : PetStatus { override val raw = "sold"; override val labelKey = "pet.enums.PetStatus.sold" }
 *     data class Unknown(override val raw: String) : PetStatus, OpenEnumUnknown<String>
 *     object Serializer : StringOpenEnumSerializer<PetStatus>("PetStatus", listOf(Available, Sold), ::Unknown)
 * }
 * ```
 *
 * [Raw] is [String] or [Long] (an integer enum). Swift's `OpenEnum` is the same pattern with `case unknown(String)`.
 */
public interface OpenEnum<out Raw : Any> {
    /** The value as on the wire. */
    public val raw: Raw

    /** True for a documented case; false for the `Unknown` one. */
    public val isKnown: Boolean get() = this !is OpenEnumUnknown<*>

    /**
     * The i18n key of the value's label, `<namespace>.enums.<Type>.<case>` (`pet.enums.PetStatus.sold`);
     * [OpenEnumLabel.UNKNOWN_KEY] for an unknown value.
     */
    public val labelKey: String
}

/** Marks the `Unknown(raw)` case of an [OpenEnum]: a value the document did not list, kept as it came. */
public interface OpenEnumUnknown<out Raw : Any> : OpenEnum<Raw> {
    /** Every unknown value shares the one neutral key. */
    override val labelKey: String get() = OpenEnumLabel.UNKNOWN_KEY
}

/**
 * The value itself when it is known, else [fallback]: the schema's `x-fallback`, or what the screen draws for a value
 * it cannot name.
 */
public fun <T : OpenEnum<*>> T.resolved(fallback: T): T = if (isKnown) this else fallback

/**
 * The serializer of an open enum: a known raw value decodes to its case, any other to `unknown(raw)`, and every case
 * encodes its [OpenEnum.raw], the unknown one included, so a value read from the server goes back unchanged.
 */
public abstract class OpenEnumSerializer<Raw : Any, T : OpenEnum<Raw>>(
    serialName: String,
    kind: PrimitiveKind,
    /** The documented cases, in the document's order. */
    public val known: List<T>,
    private val unknown: (Raw) -> T,
) : KSerializer<T> {
    private val byRaw: Map<Raw, T> = known.associateBy { it.raw }

    override val descriptor: SerialDescriptor = PrimitiveSerialDescriptor(serialName, kind)

    /** The case for [raw]: a documented one, else `unknown(raw)`. Path and query values read through it too. */
    public fun fromRaw(raw: Raw): T = byRaw[raw] ?: unknown(raw)

    /**
     * The value an option's `id` stands for (the raw value as text, `EnumOption.id`): a documented case, else
     * `unknown`; null when the text is not a raw value (`"one"` for an integer enum). Swift's `init?(optionId:)`.
     */
    public abstract fun fromOptionId(id: String): T?
}

/** An [OpenEnum] whose values are strings. */
public abstract class StringOpenEnumSerializer<T : OpenEnum<String>>(
    serialName: String,
    known: List<T>,
    unknown: (String) -> T,
) : OpenEnumSerializer<String, T>(serialName, PrimitiveKind.STRING, known, unknown) {
    override fun serialize(encoder: Encoder, value: T): Unit = encoder.encodeString(value.raw)

    override fun deserialize(decoder: Decoder): T = fromRaw(decoder.decodeString())

    override fun fromOptionId(id: String): T = fromRaw(id)
}

/**
 * An [OpenEnum] whose values are integers, carried as [Long] so an `int64` value fits. A value that is not an integer
 * (`1.5`, `"one"`) is a type error, not an unknown case: it fails the decoding.
 */
public abstract class IntegerOpenEnumSerializer<T : OpenEnum<Long>>(
    serialName: String,
    known: List<T>,
    unknown: (Long) -> T,
) : OpenEnumSerializer<Long, T>(serialName, PrimitiveKind.LONG, known, unknown) {
    override fun serialize(encoder: Encoder, value: T): Unit = encoder.encodeLong(value.raw)

    override fun fromOptionId(id: String): T? = id.toLongOrNull()?.let(::fromRaw)

    override fun deserialize(decoder: Decoder): T {
        if (decoder !is JsonDecoder) return fromRaw(decoder.decodeLong())
        val element = decoder.decodeJsonElement()
        val raw = (element as? JsonPrimitive)?.takeUnless { it.isString }?.longOrNull
            ?: throw SerializationException("${descriptor.serialName} expects an integer, got $element")
        return fromRaw(raw)
    }
}
