import Foundation
import Testing
@testable import MoldaRuntime

// `conformance/upload.json`, which the Kotlin runtime reads too (UploadPolicyTest.kt).

private let uploadCases: UploadConformance = {
    let url = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        .appendingPathComponent("../../conformance/upload.json").standardizedFileURL
    do {
        return try JSONDecoder().decode(UploadConformance.self, from: Data(contentsOf: url))
    } catch {
        fatalError("Cannot read \(url.path): \(error)")
    }
}()

struct UploadConformance: Decodable {
    struct Policy: Decodable {
        var maxAttempts: Int?
        var maxResigns: Int?
        var baseDelayMs: Int?
        var maxDelayMs: Int?
        var expiryMarginMs: Int?
    }

    struct Outcome: Decodable {
        var status: Int?
        var body: String?
        var retryAfterSeconds: Int?
        var noAnswer: Bool?
        var cancelled: Bool?
    }

    struct Decision: Decodable {
        var kind: String
        var afterMs: Int?
        var failure: String?
        var status: Int?
    }

    struct Case: Decodable, CustomTestStringConvertible, Sendable {
        var name: String
        var policy: Policy?
        var outcome: Outcome
        var attempt: Int
        var resigns: Int
        var freshSignature: Bool?
        var decision: Decision
        var testDescription: String { name }
    }

    struct Expiry: Decodable, CustomTestStringConvertible, Sendable {
        var name: String
        var expiresInMs: Int?
        var needsResign: Bool
        var testDescription: String { name }
    }

    var policy: Policy
    var cases: [Case]
    var expiry: [Expiry]
}

extension UploadConformance.Policy: Sendable {}
extension UploadConformance.Outcome: Sendable {}
extension UploadConformance.Decision: Sendable {}

private func policy(_ base: UploadConformance.Policy, _ override: UploadConformance.Policy?) -> UploadPolicy {
    UploadPolicy(
        maxAttempts: override?.maxAttempts ?? base.maxAttempts!,
        maxResigns: override?.maxResigns ?? base.maxResigns!,
        baseDelay: .milliseconds(override?.baseDelayMs ?? base.baseDelayMs!),
        maxDelay: .milliseconds(override?.maxDelayMs ?? base.maxDelayMs!),
        expiryMargin: .milliseconds(override?.expiryMarginMs ?? base.expiryMarginMs!)
    )
}

private func expected(_ decision: UploadConformance.Decision) -> UploadDecision {
    switch decision.kind {
    case "succeeded": return .succeeded
    case "resign": return .resign
    case "retry": return .retry(after: .milliseconds(decision.afterMs!))
    case "cancelled": return .cancelled
    case "failed":
        switch decision.failure {
        case "network": return .failed(.network)
        case "server": return .failed(.server(status: decision.status!))
        case "rejected": return .failed(.rejected(status: decision.status!))
        case "forbidden": return .failed(.forbidden(status: decision.status!))
        default: fatalError("Unknown failure \(decision.failure ?? "nil")")
        }
    default: fatalError("Unknown decision \(decision.kind)")
    }
}

@Suite("UploadPolicy")
struct UploadPolicyTests {
    @Test("decide", arguments: uploadCases.cases)
    func decide(_ testCase: UploadConformance.Case) {
        let outcome: UploadAttemptOutcome
        if testCase.outcome.cancelled == true {
            outcome = .cancelled
        } else if testCase.outcome.noAnswer == true {
            outcome = .noAnswer
        } else {
            outcome = .response(
                status: testCase.outcome.status!,
                body: testCase.outcome.body ?? "",
                retryAfter: testCase.outcome.retryAfterSeconds.map { .seconds($0) }
            )
        }
        let decision = policy(uploadCases.policy, testCase.policy)
            .decide(outcome, attempt: testCase.attempt, resigns: testCase.resigns, freshSignature: testCase.freshSignature ?? false)
        #expect(decision == expected(testCase.decision))
    }

    @Test("needsResign", arguments: uploadCases.expiry)
    func needsResign(_ testCase: UploadConformance.Expiry) {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let signed = SignedUpload(
            url: URL(string: "https://storage.test/a")!,
            expiresAt: testCase.expiresInMs.map { now.addingTimeInterval(TimeInterval($0) / 1000) }
        )
        #expect(policy(uploadCases.policy, nil).needsResign(signed, now: now) == testCase.needsResign)
    }
}
