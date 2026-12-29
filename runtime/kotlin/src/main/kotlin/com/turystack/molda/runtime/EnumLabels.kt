package com.turystack.molda.runtime

/** The label keys every open enum shares (ARCHITECTURE.md, "Enum labels"). */
public object OpenEnumLabel {
    /** The one key of a value the build does not know, whatever its enum: the app's neutral word for it ("Other"). */
    public const val UNKNOWN_KEY: String = "molda.enums.unknown"
}

/**
 * The words for the value from the app's own lookup (`context.getString`, a map, a remote catalogue): `words(labelKey)`,
 * else the raw value as text. An unknown value reads `words(OpenEnumLabel.UNKNOWN_KEY)`, the neutral label, then its raw
 * value.
 */
public fun OpenEnum<*>.label(words: (String) -> String?): String = words(labelKey) ?: raw.toString()

/** The value as one option of a picker: its `id` (the raw value as text), its `labelKey` and itself. */
public val <T : OpenEnum<*>> T.option: EnumOption<T> get() = EnumOption(raw.toString(), labelKey, this)

/**
 * One value of an open enum as a picker option: what a native-ui `SelectOption`, `SegmentOption` or `ChipGroupOption`
 * is made from (`id` and `label`, both strings), and the typed value behind it.
 *
 * ```kotlin
 * TurySelect(
 *     label = words("order.fields.status"),
 *     value = statusId,
 *     onChange = { statusId = it },
 *     options = OrderStatus.options.map { SelectOption(id = it.id, label = it.label(words)) },
 * )
 * ```
 */
public data class EnumOption<out T : OpenEnum<*>>(
    /** The raw value as text: what native-ui binds the selection to. */
    val id: String,
    /** The i18n key of the option's words. */
    val labelKey: String,
    val value: T,
) {
    /** The option's words from the app's lookup, as [OpenEnum.label] reads them. */
    public fun label(words: (String) -> String?): String = value.label(words)
}

/**
 * These options, plus [value]'s own when it is one this build does not know, last and with the neutral label: a picker
 * showing a value from a newer server still draws it.
 */
public fun <T : OpenEnum<*>> List<EnumOption<T>>.including(value: T?): List<EnumOption<T>> =
    if (value == null || value.isKnown) this else this + value.option
