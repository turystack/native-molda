package com.turystack.molda.e2e.words

import com.turystack.molda.runtime.MoldaDecodingJson
import com.turystack.molda.runtime.Validation
import com.turystack.molda.runtime.ValidationIssue
import com.turystack.molda.runtime.issuesFor
import com.turystack.nativei18n.TuryWords
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.io.File
import java.math.BigDecimal
import java.util.Locale

// The README's "Words through native-i18n" snippet, word for word (src/readme.test.ts).
private fun orderWords(order: Order, input: OrderInput): Pair<String, List<String>> {
    // README:begin
    TuryWords.register("pt-BR", mapOf("order.enums.OrderStatus.shipped" to "Enviado"))         // the app's words, once
    val badge = order.status.label                                                             // "Enviado"; an unknown value: "Outro"
    val messages = Validation.safeParse(input).issuesFor("total.currency").map { it.message }  // ["Curto ou pequeno demais"]
    // README:end
    return badge to messages
}

/**
 * The EdgeCases package generated with `nativeI18n = true`: its `label` and `message` read native-i18n's
 * `TuryWords.current`, so the app registers its own words once and passes no words map. native-i18n's words come
 * from its own string files, read as its JVM tests read them (a JVM test cannot load resources): what
 * `TuryWords.install(context, locale)` reads on a device.
 */
class WordsTest {
    private val resources = File(System.getProperty("nativeI18nResources"))
    private val names: Map<Int, String> = com.turystack.nativei18n.R.string::class.java.fields.associate { it.getInt(null) to it.name }
    private val installed = TuryWords.current

    private fun words(locale: Locale, folder: String): TuryWords {
        val file = Regex("""<string name="([^"]+)"[^>]*>(.*?)</string>""")
            .findAll(resources.resolve("$folder/tury_labels.xml").readText())
            .associate { it.groupValues[1] to it.groupValues[2].replace("\\'", "'").replace("\\\"", "\"").replace("&amp;", "&") }
        // No counted word is read here, so the plurals' forms are not parsed.
        return TuryWords.from(locale, { emptyMap() }) { id -> file.getValue(names.getValue(id)) }
    }

    private val english = words(Locale.ENGLISH, "values")
    private val portuguese = words(Locale.forLanguageTag("pt-BR"), "values-pt")
    private val spanish = words(Locale.forLanguageTag("es-AR"), "values-es")

    private fun currencyIssues(): List<ValidationIssue> =
        Validation.safeParse(OrderInput(total = Money(BigDecimal("10"), "R$"), lines = emptyList())).issuesFor("total.currency")

    @Before
    fun register() {
        TuryWords.unregisterAll()
        // The app's words for its own enum keys; native-i18n has the neutral label and the validation words.
        TuryWords.register("en", mapOf("order.enums.OrderStatus.shipped" to "Shipped", "order.enums.OrderStatus.draft" to "Draft"))
        TuryWords.register("pt-BR", mapOf("order.enums.OrderStatus.shipped" to "Enviado", "order.enums.OrderStatus.draft" to "Rascunho"))
    }

    @After
    fun forget() {
        TuryWords.unregisterAll()
        TuryWords.current = installed
    }

    @Test
    fun aLabelAndAValidationMessageComeOutInTwoLocales() {
        TuryWords.current = english
        assertEquals("Shipped", OrderStatus.Shipped.label)
        assertEquals("Other", OrderStatus.Unknown("returned").label)
        assertEquals("placed", OrderStatus.Placed.label)
        assertEquals(listOf("Too short or too small"), currencyIssues().map { it.message })

        TuryWords.current = portuguese
        assertEquals("Enviado", OrderStatus.Shipped.label)
        assertEquals("Outro", OrderStatus.Unknown("returned").label)
        assertEquals(listOf("Curto ou pequeno demais"), currencyIssues().map { it.message })
        assertEquals(listOf("Rascunho", "placed", "Enviado", "Outro"), OrderStatus.options(including = OrderStatus.Unknown("returned")).map { it.label })
        // An error-code enum gets its label too; with no words for its key it reads its raw value.
        assertEquals("order.limit_reached", CreateOrderErrorCode.OrderLimitReached.label)
    }

    @Test
    fun theReadmeSnippetReadsTheAppsWordsAndNativeI18nsOwn() {
        TuryWords.unregisterAll()
        TuryWords.current = portuguese
        val text =
            """{"created_at":"2026-01-01T10:00:00.000Z","order_id":"0f8fad5b-d9cb-469f-a165-70867728950e","kind":"order","status":"shipped","sequence":1,"total":{"amount":19.9,"currency":"BRL"},"lines":[{"sku":"A-1","quantity":1}]}"""
        val (badge, messages) = orderWords(MoldaDecodingJson.decodeFromString(Order.serializer(), text), OrderInput(total = Money(BigDecimal("10"), "R$"), lines = emptyList()))
        assertEquals("Enviado", badge)
        assertEquals(listOf("Curto ou pequeno demais"), messages)
        assertEquals("Outro", MoldaDecodingJson.decodeFromString(Order.serializer(), text.replace("shipped", "returned")).status.label)
    }

    @Test
    fun theAppsWordsWinOverNativeI18nsOwn() {
        TuryWords.register("pt-BR", mapOf("transfer.rowError.too_small" to "Moeda curta demais", "molda.enums.unknown" to "Outra coisa"))
        TuryWords.current = portuguese
        assertEquals(listOf("Moeda curta demais"), currencyIssues().map { it.message })
        assertEquals("Outra coisa", OrderStatus.Unknown("returned").label)
    }

    @Test
    fun everyMessageKeyHasNativeI18nsWordsInEveryLanguage() {
        TuryWords.unregisterAll()
        assertTrue(conformanceMessageKeys.size >= 12)
        for (words in listOf(english, portuguese, spanish)) {
            TuryWords.current = words
            for (key in conformanceMessageKeys) {
                val text = TuryWords.current.text("transfer.rowError.$key")
                assertNotNull("$key has no words in ${words.locale}", text)
                assertNotEquals(key, text)
            }
            // A custom issue's messageKey is `invalid`: its message is native-i18n's words for it.
            val custom = ValidationIssue(emptyList(), "custom", emptyMap())
            assertEquals("invalid", custom.messageKey)
            assertEquals(TuryWords.current.text("transfer.rowError.invalid"), custom.message)
        }
    }
}
