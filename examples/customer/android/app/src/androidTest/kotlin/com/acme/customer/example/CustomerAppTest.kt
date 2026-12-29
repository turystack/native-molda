package com.acme.customer.example

import android.content.Intent
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextClearance
import androidx.compose.ui.test.performTextInput
import androidx.test.core.app.ActivityScenario
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.net.HttpURLConnection
import java.net.URL
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The customer app against the live Design mock, the same flows as the iOS UI tests: every test resets the mock,
 * sets the scenario it needs, launches MainActivity pointed at it and drives the screens.
 *
 * Instrumentation arguments: `apiUrl` (the mock, `http://10.0.2.2:<port>` from the emulator) and `screenshots`
 * (any value turns the stills on; they go to the app's own files, read by run.mjs).
 */
@OptIn(ExperimentalTestApi::class)
@RunWith(AndroidJUnit4::class)
class CustomerAppTest {
    @get:Rule
    val compose = createEmptyComposeRule()

    private val arguments = InstrumentationRegistry.getArguments()
    private val apiUrl: String = arguments.getString("apiUrl") ?: MainActivity.DEFAULT_API_URL
    private var scenario: ActivityScenario<MainActivity>? = null

    @Before
    fun resetTheMock() = mock("/__design/reset")

    @After
    fun closeTheApp() {
        scenario?.close()
        mock("/__design/reset")
    }

    @Test
    fun test01ProfileLoadsAndShowsIssuesUnderTheirFields() {
        launch()
        waitForTag("profile.name", timeoutMillis = 20_000)
        compose.onNode(hasTestTag("profile.name") and hasText("Ana Ribeiro")).assertExists()
        compose.onNodeWithText("ana@acme.com.br", useUnmergedTree = true).assertExists()
        capture("android-01-profile-loaded")

        replaceText("profile.name", "A")
        replaceText("profile.phone", "12345")
        tap("profile.save")

        // Validation.safeParse found them before any request: too_small under the name, invalid_format under the phone.
        waitForText("Too short or too small")
        compose.onAllNodes(shows("Wrong format"), useUnmergedTree = true).onFirst().assertExists()
        compose.onNodeWithTag("profile.name").performScrollTo()
        capture("android-02-profile-field-issues")

        replaceText("profile.name", "Ana Ribeiro Lima")
        replaceText("profile.phone", "+5511998877665")
        tap("profile.save")
        waitForText("Profile saved")
        compose.onAllNodes(shows("Too short or too small"), useUnmergedTree = true).assertCountEquals(0)
        compose.onNodeWithTag("profile.notice", useUnmergedTree = true).performScrollTo()
        capture("android-03-profile-saved")
    }

    @Test
    fun test02SessionsListAndARevokeThatRefreshesIt() {
        launch()
        openTab("tab.sessions")
        waitForTag("sessions.row", timeoutMillis = 20_000)
        assertEquals(2, rowCount())
        compose.onNodeWithText("This device", useUnmergedTree = true).assertExists()
        // The method and client values through the app's words: "code" is "One-time code".
        compose.onNodeWithText("One-time code", substring = true, useUnmergedTree = true).assertExists()
        capture("android-04-sessions-list")

        tap("sessions.revoke")
        // The mutation invalidates `session`: the list is fetched again and the revoked one is gone.
        compose.waitUntil(10_000) { rowCount() == 1 }
        compose.onNodeWithTag("sessions.revoke", useUnmergedTree = true).assertDoesNotExist()
        capture("android-05-sessions-after-revoke")
    }

    @Test
    fun test03PasswordChangeShowsTheCatalogueCode() {
        // The mock's `denied` answer: 400 iam.current_password_incorrect.
        mock("/__design/scenario", """{"operationId":"post_customer_profile_change_password","scenario":"denied"}""")
        launch()
        openTab("tab.security")
        waitForTag("password.new")
        replaceText("password.current", "wrong password")
        replaceText("password.new", "short")
        tap("password.submit")
        waitForText("Too short or too small")

        replaceText("password.new", "Correct horse 42")
        tap("password.submit")
        // PostCustomerProfileChangePasswordErrorCode.IamCurrentPasswordIncorrect, in the app's words.
        waitForText("The current password is not right.")
        compose.onNodeWithTag("password.card", useUnmergedTree = true).performScrollTo()
        capture("android-06-password-4xx")
    }

    @Test
    fun test04VerificationCode() {
        launch()
        openTab("tab.security")
        waitForTag("verification.send")
        tap("verification.send")
        waitForText("Code sent")

        replaceText("verification.code", "123")
        tap("verification.verify")
        waitForText("Too short or too small")
        compose.onNodeWithTag("verification.verify", useUnmergedTree = true).performScrollTo()
        capture("android-07-verification-issue")

        replaceText("verification.code", "123456")
        tap("verification.verify")
        waitForText("Contact verified")
        capture("android-08-verification-verified")
    }

    @Test
    fun test05ValuesANewerServerSendsReadAsOther() {
        launch(newerServer = true)
        openTab("tab.sessions")
        waitForTag("sessions.row", timeoutMillis = 20_000)
        // `passkey` and `kiosk` are not in this build: both read the neutral words, never the raw value.
        compose.onNodeWithText("Other · Other", substring = true, useUnmergedTree = true).assertExists()
        compose.onNodeWithText("passkey", substring = true, useUnmergedTree = true).assertDoesNotExist()
        capture("android-09-unknown-values")
    }

    @Test
    fun test06SessionExpiredShowsSignedOut() {
        // The sessions read answers 401 access.unauthorized: QueryClient calls sessionExpired once.
        mock("/__design/scenario", """{"operationId":"get_customer_sessions","scenario":"error"}""")
        launch()
        waitForTag("profile.name", timeoutMillis = 20_000)
        openTab("tab.sessions")
        waitForTag("signedOut.signIn")
        compose.onNodeWithText("Your session ended. Sign in again to go on.", useUnmergedTree = true).assertExists()
        capture("android-10-signed-out")

        mock("/__design/reset")
        tap("signedOut.signIn")
        // Back on the tab it left, the sessions read is fetched again and answers.
        waitForTag("sessions.row", timeoutMillis = 20_000)
    }

    // Helpers

    private fun launch(newerServer: Boolean = false) {
        val intent = Intent(ApplicationProvider.getApplicationContext(), MainActivity::class.java)
            .putExtra(MainActivity.EXTRA_API_URL, apiUrl)
            .putExtra(MainActivity.EXTRA_NEWER_SERVER, newerServer)
        scenario = ActivityScenario.launch(intent)
    }

    private fun rowCount() = compose.onAllNodes(hasTestTag("sessions.row"), useUnmergedTree = true).fetchSemanticsNodes().size

    private fun waitForTag(tag: String, timeoutMillis: Long = 10_000) {
        compose.waitUntil(timeoutMillis) {
            compose.onAllNodes(hasTestTag(tag), useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty()
        }
    }

    private fun waitForText(text: String, timeoutMillis: Long = 10_000) {
        compose.waitUntil(timeoutMillis) {
            compose.onAllNodes(shows(text), useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty()
        }
    }

    /**
     * A node that says [text]: as its own text, or as the error a native-ui field reports on its control (the drawn
     * line under the field is cleared from the semantics, `error()` carries it). Substring: a field with two issues
     * shows them in one text, one per line.
     */
    private fun shows(text: String): SemanticsMatcher =
        hasText(text, substring = true) or
            SemanticsMatcher("reports the error \"$text\"") { node ->
                node.config.getOrNull(SemanticsProperties.Error)?.contains(text) == true
            }

    private fun node(tag: String): SemanticsNodeInteraction = compose.onNodeWithTag(tag, useUnmergedTree = true)

    private fun openTab(tag: String) {
        waitForTag(tag)
        node(tag).performClick()
    }

    private fun tap(tag: String) {
        waitForTag(tag)
        node(tag).performScrollTo().performClick()
    }

    private fun replaceText(tag: String, text: String) {
        val field = compose.onNodeWithTag(tag)
        field.performScrollTo()
        field.performTextClearance()
        field.performTextInput(text)
    }

    /**
     * A still of the whole screen as the device shows it (`UiAutomation.takeScreenshot`), written to the app's own files
     * (`files/screenshots/<name>.png`), which run.mjs reads with `run-as`; the app stays installed after the run for that.
     */
    private fun capture(name: String) {
        if (arguments.getString("screenshots") == null) return
        // The keyboard (and the toolbar Gboard floats over a focused field) out of the still: the field lets go of
        // the focus, as when a person is done typing.
        scenario?.onActivity { activity ->
            val keyboard = activity.getSystemService(android.view.inputmethod.InputMethodManager::class.java)
            keyboard.hideSoftInputFromWindow(activity.window.decorView.windowToken, 0)
            activity.window.decorView.findFocus()?.clearFocus()
        }
        compose.waitForIdle()
        Thread.sleep(600)
        Thread.sleep(400)
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val still = instrumentation.uiAutomation.takeScreenshot() ?: error("no screenshot for $name")
        val folder = java.io.File(instrumentation.targetContext.filesDir, "screenshots").apply { mkdirs() }
        java.io.File(folder, "$name.png").outputStream().use { still.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it) }
    }

    /** A control call to the mock (`/__design/reset`, `/__design/scenario`). */
    private fun mock(path: String, body: String? = null) {
        val connection = URL(apiUrl + path).openConnection() as HttpURLConnection
        connection.requestMethod = "POST"
        if (body != null) {
            connection.doOutput = true
            connection.setRequestProperty("content-type", "application/json")
            connection.outputStream.use { it.write(body.toByteArray()) }
        }
        val status = connection.responseCode
        connection.disconnect()
        assertEquals("the mock refused $path $body", 204, status)
    }
}
