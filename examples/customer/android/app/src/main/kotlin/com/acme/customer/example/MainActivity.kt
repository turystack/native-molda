package com.acme.customer.example

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import com.acme.customer.api.AcmeCustomerApi
import com.turystack.molda.query.QueryClient
import com.turystack.molda.query.QueryKey
import com.turystack.molda.runtime.ClientConfiguration
import com.turystack.molda.runtime.LocaleMiddleware
import com.turystack.molda.runtime.Middleware
import com.turystack.nativeui.button.TuryButton
import com.turystack.nativeui.emptystate.TuryEmptyState
import com.turystack.nativeui.generated.TuryIconName
import com.turystack.nativeui.generated.TurySpacing
import com.turystack.nativeui.layout.TuryLayout
import com.turystack.nativeui.page.TuryPage
import com.turystack.nativeui.theme.TuryProvider
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel

/**
 * The customer app: three tabs over the client Molda generated from `openapi/customer.json`.
 *
 * Sign-in is out of scope: the Design mock (`serveContract`) answers as a signed-in person. When a read or a write
 * ends the session (`access.unauthorized`), the `QueryClient` calls `sessionExpired` once and the app shows the
 * signed-out screen. The intent extras `apiUrl` and `newerServer` point it at a mock (the UI tests set them).
 */
class MainActivity : ComponentActivity() {
    private lateinit var model: AppModel

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        Words.load(this)
        model = AppModel(
            AppConfiguration(
                baseUrl = intent.getStringExtra(EXTRA_API_URL) ?: DEFAULT_API_URL,
                simulatesNewerServer = intent.getBooleanExtra(EXTRA_NEWER_SERVER, false),
            ),
        )
        setContent {
            TuryProvider {
                CustomerApp(model)
            }
        }
    }

    override fun onDestroy() {
        model.close()
        super.onDestroy()
    }

    companion object {
        const val EXTRA_API_URL = "apiUrl"
        const val EXTRA_NEWER_SERVER = "newerServer"

        /** The Mac's loopback as the emulator sees it. */
        const val DEFAULT_API_URL = "http://10.0.2.2:4517"
    }
}

data class AppConfiguration(val baseUrl: String, val simulatesNewerServer: Boolean = false)

/** The app's one client and one cache. The `QueryClient` is the app's, never the generated code's. */
class AppModel(configuration: AppConfiguration) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    val api: AcmeCustomerApi = AcmeCustomerApi(
        ClientConfiguration(
            baseUrl = configuration.baseUrl,
            // No RetryMiddleware: the QueryClient's QueryRetry.Runtime already retries reads.
            middlewares = buildList<Middleware> {
                add(LocaleMiddleware { "en" })
                if (configuration.simulatesNewerServer) add(NewerServerMiddleware())
            },
        ),
    )

    var isSignedOut by mutableStateOf(false)
        private set

    val queryClient: QueryClient = QueryClient(scope, sessionExpired = { isSignedOut = true })

    /** Back from the signed-out screen: the cache is emptied, then every read is asked again. */
    fun signInAgain() {
        queryClient.clear()
        isSignedOut = false
        queryClient.invalidate(QueryKey())
    }

    fun close() = scope.cancel()
}

@Composable
fun CustomerApp(model: AppModel) {
    var tab by rememberSaveable { mutableStateOf("profile") }
    if (model.isSignedOut) {
        SignedOutScreen(model)
        return
    }
    TuryLayout(value = tab, onChange = { tab = it }, testId = "app.layout") {
        Tab(id = "profile", label = Words.text("app.tab.profile"), icon = TuryIconName.User, testId = "tab.profile") {
            ProfileScreen(model)
        }
        Tab(id = "sessions", label = Words.text("app.tab.sessions"), icon = TuryIconName.History, testId = "tab.sessions") {
            SessionsScreen(model)
        }
        Tab(id = "security", label = Words.text("app.tab.security"), icon = TuryIconName.Lock, testId = "tab.security") {
            SecurityScreen(model)
        }
    }
}

@Composable
fun SignedOutScreen(model: AppModel) {
    TuryPage(title = Words.text("app.signedOut.title"), testId = "signedOut.page") {
        Column(verticalArrangement = Arrangement.spacedBy(TurySpacing.Lg)) {
            TuryEmptyState(
                icon = TuryIconName.Logout,
                title = Words.text("app.signedOut.title"),
                description = Words.text("app.signedOut.description"),
                testId = "signedOut.state",
            )
            TuryButton(label = Words.text("app.signedOut.action"), onPress = model::signInAgain, testId = "signedOut.signIn")
        }
    }
}
