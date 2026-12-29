package com.turystack.molda.query

import com.turystack.molda.runtime.MoldaException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import java.util.concurrent.atomic.AtomicInteger

/**
 * A write and where its last send stands. Made by [QueryClient.mutation], which adds the cache changes around it.
 *
 * ```kotlin
 * val createRole = queryClient.mutation(api.role.createRoleMutation(), invalidates = listOf(QueryKey("role")))
 * Button(onClick = { createRole.mutate(body) }, enabled = !state.isPending) { … }
 * ```
 *
 * [perform] waits for the answer and throws; [mutate] sends in the client's scope and leaves the outcome to [state].
 * When two sends overlap, [state] follows the later one.
 */
public class Mutation<Input, Output> internal constructor(
    private val scope: CoroutineScope,
    private val send: suspend (Input) -> Output,
) {
    private val mutableState = MutableStateFlow(MutationState<Input, Output>())
    private val generation = AtomicInteger()

    public val state: StateFlow<MutationState<Input, Output>> = mutableState.asStateFlow()

    /** Sends [input] and returns the answer; a failure throws its [MoldaException]. */
    public suspend fun perform(input: Input): Output {
        val current = generation.incrementAndGet()
        mutableState.value = MutationState(MutationStatus.Pending, input = input)
        try {
            val output = send(input)
            if (generation.get() == current) mutableState.value = MutationState(MutationStatus.Success, output, input = input)
            return output
        } catch (cancellation: CancellationException) {
            if (generation.get() == current) mutableState.value = MutationState()
            throw cancellation
        } catch (failure: Throwable) {
            val error = failure.toMoldaException()
            if (generation.get() == current) mutableState.value = MutationState(MutationStatus.Failure, error = error, input = input)
            throw error
        }
    }

    /** Sends [input] without waiting; the outcome is in [state]. */
    public fun mutate(input: Input) {
        scope.launch {
            try {
                perform(input)
            } catch (_: MoldaException) {
                // In state.
            }
        }
    }

    /** Back to `Idle`, forgetting the last send. */
    public fun reset() {
        generation.incrementAndGet()
        mutableState.value = MutationState()
    }
}
