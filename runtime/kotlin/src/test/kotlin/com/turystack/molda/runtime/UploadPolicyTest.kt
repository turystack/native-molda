package com.turystack.molda.runtime

import kotlinx.datetime.Instant
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.int
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.jupiter.api.DynamicTest
import org.junit.jupiter.api.TestFactory
import java.io.File
import kotlin.test.assertEquals
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.seconds

/** `conformance/upload.json`, which the Swift runtime reads too (UploadPolicyTests.swift). */
class UploadPolicyTest {
    private val file: JsonObject = MoldaJson.parseToJsonElement(File("../../conformance/upload.json").readText()).jsonObject

    private fun JsonObject.int(key: String): Int? = this[key]?.jsonPrimitive?.intOrNull

    private fun policy(override: JsonObject?): UploadPolicy {
        val base = file["policy"]!!.jsonObject
        fun value(key: String): Int = override?.int(key) ?: base.int(key)!!
        return UploadPolicy(
            maxAttempts = value("maxAttempts"),
            maxResigns = value("maxResigns"),
            baseDelay = value("baseDelayMs").milliseconds,
            maxDelay = value("maxDelayMs").milliseconds,
            expiryMargin = value("expiryMarginMs").milliseconds,
        )
    }

    private fun expected(decision: JsonObject): UploadDecision {
        val status = decision.int("status")
        return when (val kind = decision["kind"]!!.jsonPrimitive.content) {
            "succeeded" -> UploadDecision.Succeeded
            "resign" -> UploadDecision.Resign
            "retry" -> UploadDecision.Retry(decision.int("afterMs")!!.milliseconds)
            "cancelled" -> UploadDecision.Cancelled
            "failed" -> UploadDecision.Failed(
                when (val failure = decision["failure"]!!.jsonPrimitive.content) {
                    "network" -> UploadFailure.Network
                    "server" -> UploadFailure.Server(status!!)
                    "rejected" -> UploadFailure.Rejected(status!!)
                    "forbidden" -> UploadFailure.Forbidden(status!!)
                    else -> error("Unknown failure $failure")
                },
            )
            else -> error("Unknown decision $kind")
        }
    }

    @TestFactory
    fun decide(): List<DynamicTest> = file["cases"]!!.jsonArray.map { it.jsonObject }.map { case ->
        DynamicTest.dynamicTest(case["name"]!!.jsonPrimitive.content) {
            val outcome = case["outcome"]!!.jsonObject
            val attemptOutcome = when {
                outcome["cancelled"]?.jsonPrimitive?.booleanOrNull == true -> UploadAttemptOutcome.Cancelled
                outcome["noAnswer"]?.jsonPrimitive?.booleanOrNull == true -> UploadAttemptOutcome.NoAnswer
                else -> UploadAttemptOutcome.Response(
                    outcome["status"]!!.jsonPrimitive.int,
                    outcome["body"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                    outcome.int("retryAfterSeconds")?.seconds,
                )
            }
            val decision = policy(case["policy"]?.jsonObject).decide(
                attemptOutcome,
                attempt = case.int("attempt")!!,
                resigns = case.int("resigns")!!,
                freshSignature = case["freshSignature"]?.jsonPrimitive?.booleanOrNull ?: false,
            )
            assertEquals(expected(case["decision"]!!.jsonObject), decision)
        }
    }

    @TestFactory
    fun needsResign(): List<DynamicTest> = file["expiry"]!!.jsonArray.map { it.jsonObject }.map { case ->
        DynamicTest.dynamicTest(case["name"]!!.jsonPrimitive.content) {
            val now = Instant.fromEpochSeconds(1_800_000_000)
            val signed = SignedUpload("https://storage.test/a", expiresAt = case.int("expiresInMs")?.let { now + it.milliseconds })
            assertEquals(case["needsResign"]!!.jsonPrimitive.booleanOrNull, policy(null).needsResign(signed, now))
        }
    }
}
