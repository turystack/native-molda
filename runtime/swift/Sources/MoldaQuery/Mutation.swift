import Foundation
import MoldaRuntime
import Observation

/// A write and where its last send stands. Made by `QueryClient.mutation`, which adds the cache
/// changes around it.
///
///     @State private var createRole = queryClient.mutation(api.role.createRoleMutation(), invalidates: [QueryKey("role")])
///     Button("Create") { createRole.mutate(body) }.disabled(createRole.state.isPending)
///
/// `perform` waits for the answer and throws; `mutate` sends and leaves the outcome to `state`.
/// When two sends overlap, `state` follows the later one; a cancelled send goes back to `idle`.
@MainActor @Observable
public final class Mutation<Input: Sendable, Output: Sendable> {
    public private(set) var state = MutationState<Input, Output>()

    @ObservationIgnored private let send: @MainActor (Input) async throws(MoldaError) -> Output
    @ObservationIgnored private var generation = 0

    init(send: @escaping @MainActor (Input) async throws(MoldaError) -> Output) {
        self.send = send
    }

    /// Sends `input` and returns the answer.
    @discardableResult
    public func perform(_ input: Input) async throws(MoldaError) -> Output {
        generation += 1
        let current = generation
        state = MutationState(status: .pending, input: input)
        do {
            let output = try await send(input)
            if current == generation { state = MutationState(status: .success, data: output, input: input) }
            return output
        } catch {
            if current == generation {
                if case .cancelled = error {
                    state = MutationState()
                } else {
                    state = MutationState(status: .failure, error: error, input: input)
                }
            }
            throw error
        }
    }

    /// Sends `input` without waiting; the outcome is in `state`.
    public func mutate(_ input: Input) {
        Task { try? await self.perform(input) }
    }

    /// Back to `idle`, forgetting the last send.
    public func reset() {
        generation += 1
        state = MutationState()
    }
}
