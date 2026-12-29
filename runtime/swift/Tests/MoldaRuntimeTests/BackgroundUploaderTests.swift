import Foundation
import Testing
@testable import MoldaRuntime

/// A session that runs nothing: it keeps the tasks the uploader makes, and the test tells the uploader what each did.
final class StubUploadSession: BackgroundUploadSession, @unchecked Sendable {
    final class StubTask: BackgroundUploadTask, @unchecked Sendable {
        let taskIdentifier: Int
        let request: URLRequest
        let file: URL
        let description: String
        let earliestBeginDate: Date?
        private(set) var resumed = false
        private(set) var cancelled = false

        init(taskIdentifier: Int, request: URLRequest, file: URL, description: String, earliestBeginDate: Date?) {
            self.taskIdentifier = taskIdentifier
            self.request = request
            self.file = file
            self.description = description
            self.earliestBeginDate = earliestBeginDate
        }

        func resume() { resumed = true }
        func cancel() { cancelled = true }
    }

    private let lock = NSLock()
    private var made: [StubTask] = []
    var running: [(task: any BackgroundUploadTask, description: String?)] = []

    var tasks: [StubTask] { lock.withLock { made } }

    func uploadTask(with request: URLRequest, fromFile file: URL, description: String, earliestBeginDate: Date?) -> any BackgroundUploadTask {
        lock.withLock {
            let task = StubTask(
                taskIdentifier: 100 + made.count, request: request, file: file,
                description: description, earliestBeginDate: earliestBeginDate
            )
            made.append(task)
            return task
        }
    }

    func runningTasks() async -> [(task: any BackgroundUploadTask, description: String?)] {
        running
    }
}

/// A temporary file of `size` bytes.
private func temporaryFile(size: Int = 1000) throws -> URL {
    let url = FileManager.default.temporaryDirectory.appendingPathComponent("molda-upload-\(UUID().uuidString).bin")
    try Data(repeating: 7, count: size).write(to: url)
    return url
}

/// Waits until the upload's state passes `until`, at most two seconds.
private func waitFor(_ uploader: BackgroundUploader, _ id: String, until: (UploadState) -> Bool) async throws -> UploadState {
    let deadline = Date().addingTimeInterval(2)
    while Date() < deadline {
        if let state = uploader.state(of: id), until(state) { return state }
        try await Task.sleep(for: .milliseconds(5))
    }
    Issue.record("\(id) is still \(String(describing: uploader.state(of: id)))")
    throw CancellationError()
}

private func isResting(_ state: UploadState) -> Bool {
    switch state {
    case .resigning, .queued: false
    default: true
    }
}

private let signedA = SignedUpload(url: URL(string: "https://storage.test/a?sig=1")!, headers: ["Content-Type": "image/png"])
private let signedB = SignedUpload(url: URL(string: "https://storage.test/a?sig=2")!, headers: ["Content-Type": "image/png"])
private let now = Date(timeIntervalSince1970: 1_800_000_000)

/// The uploader over a stub session: what it asks the session for, and what each answer leads to
/// (ARCHITECTURE.md, "Background upload"; the rules themselves are `UploadPolicyTests`).
@Suite("BackgroundUploader")
struct BackgroundUploaderTests {
    private func uploader(_ session: StubUploadSession, sign: @escaping UploadSigner = { _ in signedB }) -> BackgroundUploader {
        BackgroundUploader(session: session, now: { now }, sign: sign)
    }

    @Test func sendsTheFileAsSignedAndReportsItsProgressUntilStored() throws {
        let session = StubUploadSession()
        let uploader = uploader(session)
        let file = try temporaryFile(size: 1000)
        let updates = uploader.updates(for: "f1")

        uploader.upload(file, id: "f1", signed: signedA)
        let task = try #require(session.tasks.first)
        #expect(task.resumed)
        #expect(task.request.url == signedA.url)
        #expect(task.request.httpMethod == "PUT")
        #expect(task.request.value(forHTTPHeaderField: "Content-Type") == "image/png")
        #expect(task.file == file)
        #expect(task.earliestBeginDate == nil)
        // The task carries the upload, so a relaunched process can decide what follows.
        #expect(BackgroundUploader.job(from: task.description)?.id == "f1")
        #expect(uploader.state(of: "f1") == .uploading(TransferProgress(direction: .upload, completedBytes: 0, totalBytes: 1000)))

        uploader.sent(task: task.taskIdentifier, bytes: 400, of: 1000)
        #expect(uploader.state(of: "f1") == .uploading(TransferProgress(direction: .upload, completedBytes: 400, totalBytes: 1000)))
        uploader.completed(task: task.taskIdentifier, description: task.description, status: 200, retryAfter: nil, error: nil)
        #expect(uploader.state(of: "f1") == .succeeded)
        #expect(session.tasks.count == 1)
        _ = updates
    }

    @Test func anExpiredSignatureIsSignedAgainAndTheFileGoesAgainFromItsFirstByte() async throws {
        let session = StubUploadSession()
        let signed = Counter()
        let uploader = uploader(session) { id in
            #expect(id == "f1")
            await signed.increment()
            return signedB
        }
        let file = try temporaryFile()

        uploader.upload(file, id: "f1", signed: signedA)
        let first = session.tasks[0]
        uploader.sent(task: first.taskIdentifier, bytes: 900, of: 1000)
        uploader.received(task: first.taskIdentifier, data: Data("<Error><Code>AccessDenied</Code><Message>Request has expired</Message></Error>".utf8))
        uploader.completed(task: first.taskIdentifier, description: first.description, status: 403, retryAfter: nil, error: nil)

        let state = try await waitFor(uploader, "f1", until: isResting)
        #expect(state == .uploading(TransferProgress(direction: .upload, completedBytes: 0, totalBytes: 1000)))
        #expect(await signed.value == 1)
        let second = try #require(session.tasks.last)
        #expect(session.tasks.count == 2)
        #expect(second.request.url == signedB.url)
        #expect(second.earliestBeginDate == nil)
        #expect(BackgroundUploader.job(from: second.description)?.freshSignature == true)

        uploader.completed(task: second.taskIdentifier, description: second.description, status: 200, retryAfter: nil, error: nil)
        #expect(uploader.state(of: "f1") == .succeeded)
    }

    @Test func aFreshSignatureRefusedAgainIsForbidden() async throws {
        let session = StubUploadSession()
        let uploader = uploader(session)
        uploader.upload(try temporaryFile(), id: "f1", signed: signedA)
        let first = session.tasks[0]
        uploader.completed(task: first.taskIdentifier, description: first.description, status: 403, retryAfter: nil, error: nil)
        _ = try await waitFor(uploader, "f1", until: isResting)
        let second = session.tasks[1]
        uploader.completed(task: second.taskIdentifier, description: second.description, status: 403, retryAfter: nil, error: nil)
        #expect(uploader.state(of: "f1") == .failed(.forbidden(status: 403)))
    }

    @Test func noSignatureOrOneAboutToExpireSignsBeforeTheFirstAttempt() async throws {
        let session = StubUploadSession()
        let uploader = uploader(session)
        uploader.upload(try temporaryFile(), id: "none", signed: nil)
        var expiring = signedA
        expiring.expiresAt = now.addingTimeInterval(10)
        uploader.upload(try temporaryFile(), id: "expiring", signed: expiring)

        _ = try await waitFor(uploader, "none", until: isResting)
        _ = try await waitFor(uploader, "expiring", until: isResting)
        #expect(session.tasks.count == 2)
        #expect(session.tasks.allSatisfy { $0.request.url == signedB.url })
    }

    @Test func aServerWithoutAnAnswerIsTriedAgainLaterBySchedulingTheTask() throws {
        let session = StubUploadSession()
        let uploader = uploader(session)
        uploader.upload(try temporaryFile(), id: "f1", signed: signedA)

        let first = session.tasks[0]
        uploader.completed(task: first.taskIdentifier, description: first.description, status: 503, retryAfter: "7", error: nil)
        let second = try #require(session.tasks.last)
        #expect(second.earliestBeginDate == now.addingTimeInterval(7))
        #expect(second.request.url == signedA.url)
        #expect(second.resumed)
        #expect(uploader.state(of: "f1") == .waitingToRetry(attempt: 2, at: now.addingTimeInterval(7)))

        // No answer at all, then the last attempts: a network failure.
        var task = second
        for attempt in 2 ... 5 {
            uploader.completed(task: task.taskIdentifier, description: task.description, status: nil, retryAfter: nil, error: URLError(.networkConnectionLost))
            if attempt < 5 {
                task = try #require(session.tasks.last)
                #expect(task.earliestBeginDate == now.addingTimeInterval(TimeInterval(1 << (attempt - 1))))
            }
        }
        #expect(session.tasks.count == 5)
        #expect(uploader.state(of: "f1") == .failed(.network))

        // Retry starts again from the first attempt, with the signature it had.
        uploader.retry(id: "f1")
        #expect(session.tasks.count == 6)
        #expect(BackgroundUploader.job(from: session.tasks[5].description)?.attempt == 1)
        #expect(session.tasks[5].earliestBeginDate == nil)
    }

    @Test func aRejectedFileIsNotSentAgain() throws {
        let session = StubUploadSession()
        let uploader = uploader(session)
        uploader.upload(try temporaryFile(), id: "f1", signed: signedA)
        let first = session.tasks[0]
        uploader.completed(task: first.taskIdentifier, description: first.description, status: 413, retryAfter: nil, error: nil)
        #expect(uploader.state(of: "f1") == .failed(.rejected(status: 413)))
        #expect(session.tasks.count == 1)
    }

    @Test func cancellingStopsTheTaskAndNothingIsSentAgain() async throws {
        let session = StubUploadSession()
        let uploader = uploader(session)
        uploader.upload(try temporaryFile(), id: "f1", signed: signedA)
        let task = session.tasks[0]

        uploader.cancel(id: "f1")
        #expect(task.cancelled)
        uploader.completed(task: task.taskIdentifier, description: task.description, status: nil, retryAfter: nil, error: URLError(.cancelled))
        #expect(uploader.state(of: "f1") == .cancelled)
        #expect(session.tasks.count == 1)

        // Cancelled while signing: the signature that arrives starts nothing.
        let gate = Barrier(size: 2)
        let slow = BackgroundUploader(session: session, now: { now }) { _ in
            await gate.arrive()
            return signedB
        }
        slow.upload(try temporaryFile(), id: "f2", signed: nil)
        slow.cancel(id: "f2")
        await gate.arrive()
        try await Task.sleep(for: .milliseconds(50))
        #expect(slow.state(of: "f2") == .cancelled)
        #expect(session.tasks.count == 1)
    }

    @Test func aSignatureThatCannotBeFetchedFailsTheUpload() async throws {
        struct Offline: Error {}
        let session = StubUploadSession()
        let uploader = uploader(session) { _ in throw Offline() }
        uploader.upload(try temporaryFile(), id: "f1", signed: nil)
        let state = try await waitFor(uploader, "f1", until: isResting)
        #expect(state == .failed(.signing("Offline()")))
    }

    @Test func aFileThatIsNotThereFails() {
        let uploader = uploader(StubUploadSession())
        uploader.upload(URL(fileURLWithPath: "/nonexistent/\(UUID().uuidString)"), id: "f1", signed: signedA)
        #expect(uploader.state(of: "f1") == .failed(.fileMissing))
    }

    @Test func aRelaunchedProcessPicksUpTheTasksAnEarlierOneStarted() async throws {
        // An earlier process started the upload; this one only has the session's tasks and their descriptions.
        let earlier = StubUploadSession()
        let file = try temporaryFile(size: 500)
        uploader(earlier).upload(file, id: "f1", signed: signedA)
        let running = earlier.tasks[0]

        let session = StubUploadSession()
        session.running = [(task: running, description: running.description)]
        let relaunched = uploader(session)
        await relaunched.restore()
        #expect(relaunched.state(of: "f1") == .uploading(TransferProgress(direction: .upload, completedBytes: 0, totalBytes: 500)))

        relaunched.sent(task: running.taskIdentifier, bytes: 250, of: 500)
        #expect(relaunched.state(of: "f1") == .uploading(TransferProgress(direction: .upload, completedBytes: 250, totalBytes: 500)))
        relaunched.completed(task: running.taskIdentifier, description: running.description, status: 403, retryAfter: nil, error: nil)
        _ = try await waitFor(relaunched, "f1", until: isResting)
        #expect(session.tasks.last?.request.url == signedB.url)

        // A task that ended while no process ran arrives with only its description.
        let other = StubUploadSession()
        let fresh = uploader(other)
        fresh.completed(task: 999, description: running.description, status: 200, retryAfter: nil, error: nil)
        #expect(fresh.state(of: "f1") == .succeeded)
    }

    @Test func theBackgroundEventsHandlerIsCalledOnceTheSessionDeliveredThem() async {
        let uploader = uploader(StubUploadSession())
        let called = Counter()
        await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
            uploader.handleEvents {
                Task {
                    await called.increment()
                    done.resume()
                }
            }
            uploader.finishedEvents()
        }
        uploader.finishedEvents()
        try? await Task.sleep(for: .milliseconds(20))
        #expect(await called.value == 1)
    }

    @Test func updatesStartWithTheCurrentState() async throws {
        let session = StubUploadSession()
        let uploader = uploader(session)
        uploader.upload(try temporaryFile(size: 10), id: "f1", signed: signedA)
        var iterator = uploader.updates(for: "f1").makeAsyncIterator()
        #expect(await iterator.next() == .uploading(TransferProgress(direction: .upload, completedBytes: 0, totalBytes: 10)))
        let task = session.tasks[0]
        uploader.completed(task: task.taskIdentifier, description: task.description, status: 201, retryAfter: nil, error: nil)
        #expect(await iterator.next() == .succeeded)
    }
}

/// Answers upload tasks from a list of statuses and keeps what each request carried.
final class UploadStubProtocol: URLProtocol, @unchecked Sendable {
    struct Seen: Sendable {
        var url: URL?
        var method: String?
        var contentType: String?
        var bodyBytes: Int
    }

    nonisolated(unsafe) static var answers: [(status: Int, body: String)] = []
    nonisolated(unsafe) static var seen: [Seen] = []

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        let bytes = request.httpBody?.count ?? request.httpBodyStream.map(Self.count) ?? 0
        Self.seen.append(Seen(url: request.url, method: request.httpMethod, contentType: request.value(forHTTPHeaderField: "Content-Type"), bodyBytes: bytes))
        let answer = Self.answers.isEmpty ? (status: 200, body: "") : Self.answers.removeFirst()
        let response = HTTPURLResponse(url: request.url!, statusCode: answer.status, httpVersion: "HTTP/1.1", headerFields: [:])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(answer.body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}

    private static func count(_ stream: InputStream) -> Int {
        stream.open()
        defer { stream.close() }
        var total = 0
        var buffer = [UInt8](repeating: 0, count: 4096)
        while stream.hasBytesAvailable {
            let read = stream.read(&buffer, maxLength: buffer.count)
            guard read > 0 else { break }
            total += read
        }
        return total
    }
}

/// The uploader over a real `URLSession` and its delegate: an ephemeral configuration with a `URLProtocol` stub, since
/// a background configuration needs an app.
@Suite("BackgroundUploader over URLSession", .serialized)
struct BackgroundUploaderSessionTests {
    @Test func theDelegateCarriesTheAnswerTheBodyAndTheReSign() async throws {
        UploadStubProtocol.answers = [
            (403, "<Error><Code>AccessDenied</Code><Message>Request has expired</Message></Error>"),
            (200, ""),
        ]
        UploadStubProtocol.seen = []
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [UploadStubProtocol.self]
        let uploader = BackgroundUploader(configuration: configuration) { _ in signedB }
        let file = try temporaryFile(size: 4096)

        uploader.upload(file, id: "f1", signed: signedA)
        let deadline = Date().addingTimeInterval(5)
        while uploader.state(of: "f1") != .succeeded, Date() < deadline {
            try await Task.sleep(for: .milliseconds(10))
        }
        #expect(uploader.state(of: "f1") == .succeeded)
        #expect(UploadStubProtocol.seen.map(\.url) == [signedA.url, signedB.url])
        #expect(UploadStubProtocol.seen.allSatisfy { $0.method == "PUT" && $0.contentType == "image/png" })
        #expect(UploadStubProtocol.seen.map(\.bodyBytes) == [4096, 4096])
    }
}
