package com.turystack.molda.query

import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.emptyFlow

/**
 * Tells the client when the app comes back to the foreground, so it refetches what went stale while it was away, and
 * when it goes to the background, so a realtime connection closes. On Android, adapt `ProcessLifecycleOwner`
 * (ARCHITECTURE.md, "State (phase 2)"); this module has no Android dependency.
 */
public interface AppLifecycle {
    public val foregrounds: Flow<Unit>

    /** The app went to the background. A source that cannot tell keeps the default: no event ever. */
    public val backgrounds: Flow<Unit> get() = emptyFlow()
}

/** Tells the client when the connection comes back after it was lost. On Android, adapt `ConnectivityManager`. */
public interface Connectivity {
    public val reconnections: Flow<Unit>
}

/** A lifecycle pushed by hand: tests, and an app that hears about it elsewhere. */
public class ManualAppLifecycle : AppLifecycle {
    private val events = MutableSharedFlow<Unit>(extraBufferCapacity = 64)
    private val backgroundEvents = MutableSharedFlow<Unit>(extraBufferCapacity = 64)

    override val foregrounds: Flow<Unit> = events.asSharedFlow()

    override val backgrounds: Flow<Unit> = backgroundEvents.asSharedFlow()

    /** The app came back to the foreground. */
    public fun enteredForeground() {
        events.tryEmit(Unit)
    }

    /** The app went to the background. */
    public fun enteredBackground() {
        backgroundEvents.tryEmit(Unit)
    }
}

/** A connectivity pushed by hand: tests, and an app that watches the network itself. */
public class ManualConnectivity : Connectivity {
    private val events = MutableSharedFlow<Unit>(extraBufferCapacity = 64)

    override val reconnections: Flow<Unit> = events.asSharedFlow()

    /** The connection came back. */
    public fun reconnected() {
        events.tryEmit(Unit)
    }
}
