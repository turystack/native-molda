package com.acme.customer.example

import android.content.Context
import com.turystack.molda.runtime.ApiException
import com.turystack.molda.runtime.FieldError
import com.turystack.molda.runtime.MoldaException
import com.turystack.molda.runtime.ValidationIssue
import com.turystack.molda.runtime.issuesFor
import org.json.JSONObject

/**
 * The app's own words, by key: `words/en.json`, the one catalogue the iOS and the Android app both read (an asset
 * here). It holds the enum labels Molda names (`session.enums.SessionMethod.code`, `molda.enums.unknown`), the
 * catalogue codes of the errors (`<Operation>ErrorCode` labels) and react-i18n's words for the validation message
 * keys (`too_small`, `invalid_format`, …), which native-i18n does not carry yet.
 */
object Words {
    @Volatile private var catalogue: Map<String, String> = emptyMap()

    fun load(context: Context) {
        if (catalogue.isNotEmpty()) return
        val json = JSONObject(context.assets.open("en.json").bufferedReader().use { it.readText() })
        catalogue = json.keys().asSequence().associateWith { json.getString(it) }
    }

    /** The lookup Molda's `label(words)` takes: the words, or `null` for a key the catalogue lacks. */
    val lookup: (String) -> String? = { catalogue[it] }

    /** An app string; the key itself when it is missing, so a gap shows on screen. */
    fun text(key: String): String = catalogue[key] ?: key

    /**
     * What a field shows under itself: its client-side issues in the catalogue's words, then what the API refused
     * at the same path (its code's words, else its message). `null` when the field is fine.
     */
    fun fieldMessage(field: String, issues: List<ValidationIssue>, serverErrors: List<FieldError>): String? {
        val client = issues.issuesFor(field).map { catalogue[it.messageKey] ?: it.code }
        val server = serverErrors.filter { it.path == field }.map { catalogue[it.code] ?: it.message }
        return (client + server).takeIf { it.isNotEmpty() }?.joinToString("\n")
    }

    /** The words for an error the screen did not branch on: the API's message for a 4xx, a generic line otherwise. */
    fun message(error: MoldaException): String =
        if (error is ApiException && !error.isUnexpected) error.message.orEmpty() else text("app.error.unexpected")
}
