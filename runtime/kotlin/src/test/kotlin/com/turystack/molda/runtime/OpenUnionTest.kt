package com.turystack.molda.runtime

import kotlinx.coroutines.test.runTest
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertTrue

@Serializable
data class Cat(@SerialName("pet_type") val petType: String, val lives: Int)

@Serializable
data class Dog(@SerialName("pet_type") val petType: String, val breed: String)

// The shape the generator writes for `Pet: oneOf [Cat, Dog]` with `discriminator: pet_type`.
@Serializable(with = Animal.Serializer::class)
sealed interface Animal : OpenUnion {
    data class CatCase(val value: Cat) : Animal
    data class DogCase(val value: Dog) : Animal
    data class Unknown(override val raw: JsonElement) : Animal, OpenUnionUnknown

    override fun toJsonElement(): JsonElement = MoldaJson.encodeToJsonElement(Serializer, this)

    object Serializer : OpenUnionSerializer<Animal>(
        "Animal",
        "pet_type",
        listOf(
            UnionVariant<Animal, Cat>(listOf("cat"), Cat.serializer(), ::CatCase) { (it as? CatCase)?.value },
            UnionVariant<Animal, Dog>(listOf("dog", "puppy"), Dog.serializer(), ::DogCase) { (it as? DogCase)?.value },
        ),
        ::Unknown,
    )
}

// `Limit: oneOf [number, string]`, no discriminator: the variants are tried in order.
@Serializable(with = Limit.Serializer::class)
sealed interface Limit : OpenUnion {
    data class Variant1(val value: Double) : Limit
    data class Variant2(val value: String) : Limit
    data class Unknown(override val raw: JsonElement) : Limit, OpenUnionUnknown

    override fun toJsonElement(): JsonElement = MoldaJson.encodeToJsonElement(Serializer, this)

    object Serializer : OpenUnionSerializer<Limit>(
        "Limit",
        null,
        listOf(
            UnionVariant<Limit, Double>(emptyList(), Double.serializer(), ::Variant1) { (it as? Variant1)?.value },
            UnionVariant<Limit, String>(emptyList(), String.serializer(), ::Variant2) { (it as? Variant2)?.value },
        ),
        ::Unknown,
    )
}

class OpenUnionTest {
    @Test
    fun theDiscriminatorPicksTheVariant() {
        val animals = MoldaJson.decodeFromString(
            ListSerializer(Animal.serializer()),
            """[{"pet_type":"cat","lives":7},{"pet_type":"puppy","breed":"mutt"}]""",
        )
        assertEquals(listOf(Animal.CatCase(Cat("cat", 7)), Animal.DogCase(Dog("puppy", "mutt"))), animals)
        assertTrue(animals.all { it.isKnown })
    }

    @Test
    fun anUnknownDiscriminatorDecodesAndEncodesBackUnchanged() {
        val text = """{"pet_type":"bird","wings":2}"""
        val animal = MoldaJson.decodeFromString(Animal.serializer(), text)
        assertIs<Animal.Unknown>(animal)
        assertFalse(animal.isKnown)
        assertEquals(text, MoldaJson.encodeToString(Animal.serializer(), animal))
        // No discriminator at all is unknown too.
        assertIs<Animal.Unknown>(MoldaJson.decodeFromString(Animal.serializer(), """{"lives":1}"""))
    }

    @Test
    fun aKnownDiscriminatorWithABrokenBodyIsADecodingError() {
        assertFailsWith<SerializationException> { MoldaJson.decodeFromString(Animal.serializer(), """{"pet_type":"cat"}""") }
    }

    @Test
    fun aVariantWritesItsOwnValue() {
        assertEquals("""{"pet_type":"cat","lives":7}""", MoldaJson.encodeToString(Animal.serializer(), Animal.CatCase(Cat("cat", 7))))
    }

    @Test
    fun withoutADiscriminatorTheFirstVariantThatReadsWins() {
        assertEquals(Limit.Variant1(10.0), MoldaJson.decodeFromString(Limit.serializer(), "10"))
        assertEquals(Limit.Variant2("ten"), MoldaJson.decodeFromString(Limit.serializer(), "\"ten\""))
        assertIs<Limit.Unknown>(MoldaJson.decodeFromString(Limit.serializer(), "[1]"))
        assertEquals("[1]", MoldaJson.encodeToString(Limit.serializer(), Limit.Unknown(MoldaJson.parseToJsonElement("[1]"))))
    }

    @Test
    fun anotherFormatIsRefused() {
        assertFailsWith<SerializationException> {
            NotJson.encodeToString(Animal.serializer(), Animal.CatCase(Cat("cat", 1)))
        }
    }

    @Test
    fun aQueryOrPathValueIsTheWireValue() {
        val query = buildQuery {
            add("limit", Limit.Variant1(10.0))
            add("name", Limit.Variant2("a b"))
            add("raw", Limit.Unknown(JsonPrimitive(2.50)))
            add("element", JsonPrimitive("x"))
            add("flag", JsonPrimitive(true))
        }
        assertEquals("limit=10&name=a%20b&raw=2.5&element=x&flag=true", UrlEncoding.queryString(query))
        assertEquals("10", UrlEncoding.pathSegment(Limit.Variant1(10.0)))
        assertEquals("0", UrlEncoding.text(JsonPrimitive(0.0)))
    }

    @Test
    fun aRuleWithoutAtJudgesTheValueAtTheCurrentPath() {
        val context = ValidationContext()
        context.at("limit") {
            string("x", at = null, minLength = 2)
            array(listOf("a", "a"), at = null, uniqueItems = true)
        }
        context.array(listOf(1), at = null, minItems = 2)
        assertEquals(
            listOf(
                ValidationIssue(listOf("limit"), "too_small", mapOf("minimum" to "2", "origin" to "string", "inclusive" to "true")),
                ValidationIssue(listOf("limit", "1"), "custom", mapOf("origin" to "array", "check" to "unique_items")),
                ValidationIssue(emptyList(), "too_small", mapOf("minimum" to "2", "origin" to "array", "inclusive" to "true")),
            ),
            context.issues,
        )
    }

    @Test
    fun sendBytesReturnsTheBodyAsItCame() = runTest {
        val client = HttpClient(
            ClientConfiguration(baseUrl = "https://api.tury.dev", transport = { HttpResponse(200, mapOf("content-type" to "text/plain"), "alive".encodeToByteArray()) }),
        )
        assertContentEquals("alive".encodeToByteArray(), client.sendBytes(HttpRequest(HttpMethod.Get, "/health"), setOf(200)))
        val failing = HttpClient(ClientConfiguration(baseUrl = "https://api.tury.dev", transport = { HttpResponse(503) }))
        assertEquals(503, assertFailsWith<ApiException> { failing.sendBytes(HttpRequest(HttpMethod.Get, "/health"), setOf(200)) }.status)
    }

    // A format that is not JSON: the union serializer refuses it instead of writing nonsense.
    private object NotJson : kotlinx.serialization.StringFormat {
        override val serializersModule = Json.serializersModule

        override fun <T> encodeToString(serializer: kotlinx.serialization.SerializationStrategy<T>, value: T): String {
            serializer.serialize(object : kotlinx.serialization.encoding.AbstractEncoder() {
                override val serializersModule = Json.serializersModule
            }, value)
            return ""
        }

        override fun <T> decodeFromString(deserializer: kotlinx.serialization.DeserializationStrategy<T>, string: String): T = throw UnsupportedOperationException()
    }
}
