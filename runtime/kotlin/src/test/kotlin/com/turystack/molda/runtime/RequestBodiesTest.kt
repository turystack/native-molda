package com.turystack.molda.runtime

import kotlinx.serialization.EncodeDefault
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.math.BigDecimal
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertTrue

// What the generator writes for a schema with a required nullable, an optional and a defaulted property.
@Serializable
data class Ticket(
    @SerialName("assignee") val assignee: String?,
    @EncodeDefault(EncodeDefault.Mode.NEVER) @SerialName("note") val note: String? = null,
    @SerialName("currency") val currency: String = "BRL",
    @Serializable(with = BigDecimalStringSerializer::class) @SerialName("amount") val amount: BigDecimal = BigDecimal("0.00"),
)

class RequestBodiesTest {
    @Test
    fun aMultipartBodyHasTextFileAndJsonPartsAndTheBoundaryInItsContentType() {
        val form = MultipartFormData("b").apply {
            append("caption", "receipt")
            appendFile("file", "abc".encodeToByteArray(), fileName = "scan.png", mediaType = "image/png")
            appendFile("none", null, fileName = "none")
            appendJson("meta", buildJsonObject { put("a", 1) })
            appendJson("nothing", null)
        }
        val body = assertIs<HttpBody.Bytes>(form.body())

        assertEquals("multipart/form-data; boundary=b", body.contentType)
        assertEquals(
            "--b\r\nContent-Disposition: form-data; name=\"caption\"\r\n\r\nreceipt\r\n" +
                "--b\r\nContent-Disposition: form-data; name=\"file\"; filename=\"scan.png\"\r\nContent-Type: image/png\r\n\r\nabc\r\n" +
                "--b\r\nContent-Disposition: form-data; name=\"meta\"\r\nContent-Type: application/json\r\n\r\n{\"a\":1}\r\n" +
                "--b--\r\n",
            body.bytes().decodeToString(),
        )
        assertEquals(3, form.parts.size)
    }

    @Test
    fun aRandomBoundaryIsNewForEveryBody() {
        val first = MultipartFormData().boundary
        val second = MultipartFormData().boundary
        assertTrue(first.startsWith("molda-") && first != second)
    }

    @Test
    fun anEnumAndADecimalAreWrittenAsAUrlWritesThem() {
        val form = FormUrlEncodedBody().apply {
            append("total", BigDecimal("12.30"))
            append("kind", JsonPrimitive("a b"))
        }
        assertEquals("total=12.3&kind=a%20b", form.text(), "a decimal in its shortest plain digits, as Swift writes it")
    }

    @Test
    fun aRequiredNullIsWrittenAndAnAbsentOptionalIsNot() {
        assertEquals(
            """{"assignee":null,"currency":"BRL","amount":"0"}""",
            MoldaJson.encodeToString(Ticket.serializer(), Ticket(assignee = null)),
        )
        assertEquals(
            """{"assignee":"ana","note":"n","currency":"USD","amount":"19.99"}""",
            MoldaJson.encodeToString(Ticket.serializer(), Ticket("ana", "n", "USD", BigDecimal("19.99"))),
        )
    }

    @Test
    fun theClientReadsAMissingNullableKeyAsNull() {
        val lenient = lenientDecoding(MoldaJson)
        assertEquals(Ticket(assignee = null), lenient.decodeFromString(Ticket.serializer(), "{}"))
        assertEquals(BigDecimal("19.99"), lenient.decodeFromString(Ticket.serializer(), """{"amount":19.99}""").amount)
    }
}
