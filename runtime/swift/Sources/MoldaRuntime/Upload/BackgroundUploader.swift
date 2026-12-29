import Foundation

/// One upload task of a `BackgroundUploadSession`: a `URLSessionUploadTask` in an app.
public protocol BackgroundUploadTask: AnyObject, Sendable {
    var taskIdentifier: Int { get }
    func resume()
    func cancel()
}

extension URLSessionTask: BackgroundUploadTask {}

/// What a `BackgroundUploader` sends through: a background `URLSession` in an app, a stub in a test. The session
/// tells the uploader what happens through `BackgroundUploader`'s `sent`, `received` and `completed`, as the
/// `URLSession` delegate does.
public protocol BackgroundUploadSession: AnyObject, Sendable {
    /// A task that sends `file` as `request`'s body, its `taskDescription` set to `description`, not starting before
    /// `earliestBeginDate`. The uploader resumes it.
    func uploadTask(with request: URLRequest, fromFile file: URL, description: String, earliestBeginDate: Date?) -> any BackgroundUploadTask
    /// The tasks still running, each with its description: after a relaunch, the ones an earlier process started.
    func runningTasks() async -> [(task: any BackgroundUploadTask, description: String?)]
}

/// Sends files to signed URLs in the system's background transfer (`UPL-8`): the upload goes on while the app is
/// suspended and after it is killed, reports its progress, waits and sends again when storage does not answer, and
/// asks the backend for a fresh signature when the one in hand was refused or is about to expire
/// (ARCHITECTURE.md, "Background upload"; the rules are `UploadPolicy`'s).
///
/// Create it once, at launch, with the same identifier every time, so a relaunched app finds the transfers it left;
/// `sign` is the generated client's `sign-upload` call for the file:
///
///     let uploader = BackgroundUploader(identifier: "com.acme.uploads") { id in
///         let answer = try await api.files.signUpload(fileId: id)
///         return SignedUpload(url: answer.url, headers: answer.headers, expiresAt: answer.expiresAt)
///     }
///     uploader.upload(fileURL, id: file.id, signed: SignedUpload(url: answer.url, expiresAt: answer.expiresAt))
///     for await state in uploader.updates(for: file.id) { row.state = state }
///
/// and hand it the app delegate's background events:
///
///     func application(_ application: UIApplication, handleEventsForBackgroundURLSession identifier: String,
///                      completionHandler: @escaping () -> Void) {
///         uploader.handleEvents(completionHandler: completionHandler)
///     }
public final class BackgroundUploader: @unchecked Sendable {
    /// One file's upload as its task carries it (`taskDescription`), so a process that did not start the task can
    /// still decide what follows.
    struct Job: Codable, Hashable, Sendable {
        var id: String
        var file: URL
        var signed: SignedUpload?
        var attempt: Int
        var resigns: Int
        var freshSignature: Bool
    }

    /// The answer's body kept for the rules (an expired signature says so there).
    static let bodyLimit = 16 * 1024

    public let policy: UploadPolicy
    private let sign: UploadSigner
    private let now: @Sendable () -> Date

    private let lock = NSLock()
    private var session: (any BackgroundUploadSession)?
    private var jobs: [String: Job] = [:]
    private var tasks: [String: any BackgroundUploadTask] = [:]
    private var taskIDs: [Int: String] = [:]
    private var bodies: [Int: Data] = [:]
    private var states: [String: UploadState] = [:]
    private var cancelled: Set<String> = []
    private var signing: [String: Task<Void, Never>] = [:]
    private var observers: [String: [UUID: AsyncStream<UploadState>.Continuation]] = [:]
    private var eventsCompletion: (@Sendable () -> Void)?

    /// Over a background `URLSession` of `identifier`, which keeps the transfers while the app is suspended or gone.
    public convenience init(identifier: String, policy: UploadPolicy = UploadPolicy(), sign: @escaping UploadSigner) {
        let configuration = URLSessionConfiguration.background(withIdentifier: identifier)
        configuration.sessionSendsLaunchEvents = true
        configuration.isDiscretionary = false
        self.init(configuration: configuration, policy: policy, sign: sign)
    }

    /// Over a `URLSession` of `configuration`: the `identifier` initializer's background one in an app; a test passes
    /// an ephemeral one (a background configuration needs an app).
    public init(configuration: URLSessionConfiguration, policy: UploadPolicy = UploadPolicy(), sign: @escaping UploadSigner) {
        self.policy = policy
        self.sign = sign
        now = { Date() }
        // The delegate's queue starts suspended: a background session delivers what happened while the app was gone
        // as soon as it exists, and the uploader must hold the session first.
        let queue = OperationQueue()
        queue.maxConcurrentOperationCount = 1
        queue.isSuspended = true
        let delegate = BackgroundUploadDelegate(uploader: self)
        let session = URLSession(configuration: configuration, delegate: delegate, delegateQueue: queue)
        lock.withLock { self.session = URLSessionUploadSession(session: session) }
        queue.isSuspended = false
        Task { await self.restore() }
    }

    /// Over any session, a stub in a test. Call `restore()` to pick up the tasks it already runs.
    public init(
        session: any BackgroundUploadSession,
        policy: UploadPolicy = UploadPolicy(),
        now: @escaping @Sendable () -> Date = { Date() },
        sign: @escaping UploadSigner
    ) {
        self.policy = policy
        self.sign = sign
        self.now = now
        self.session = session
    }

    // MARK: - The app's calls

    /// Sends `file` as the upload `id` (the backend's id of the file). `signed` is the backend's answer to
    /// `sign-upload`; `nil`, or one that expires within `policy.expiryMargin`, signs first. A file uploading under
    /// `id` already is left as it is.
    public func upload(_ file: URL, id: String, signed: SignedUpload?) {
        let running = lock.withLock { () -> Bool in
            if case .uploading = states[id] { return true }
            if case .resigning = states[id] { return true }
            if case .waitingToRetry = states[id] { return true }
            cancelled.remove(id)
            return false
        }
        guard !running else { return }
        let job = Job(id: id, file: file, signed: signed, attempt: 0, resigns: 0, freshSignature: false)
        set(id, .queued)
        begin(job)
    }

    /// Stops the upload `id`: its task is cancelled, nothing is sent again, and its state ends `cancelled`.
    public func cancel(id: String) {
        let (task, signTask) = lock.withLock { () -> ((any BackgroundUploadTask)?, Task<Void, Never>?) in
            cancelled.insert(id)
            return (tasks[id], signing.removeValue(forKey: id))
        }
        signTask?.cancel()
        if let task {
            task.cancel() // `completed` ends it as cancelled
        } else {
            lock.withLock { _ = jobs.removeValue(forKey: id) }
            set(id, .cancelled)
        }
    }

    /// Sends a failed upload again from its first attempt, signing first when its signature may no longer grant it.
    public func retry(id: String) {
        guard let job = lock.withLock({ () -> Job? in
            guard case let .failed(failure) = states[id], var job = jobs[id] else { return nil }
            job.attempt = 0
            job.resigns = 0
            job.freshSignature = false
            if case .forbidden = failure { job.signed = nil }
            return job
        }) else { return }
        set(id, .queued)
        begin(job)
    }

    /// The upload's state, `nil` for an id it does not know.
    public func state(of id: String) -> UploadState? {
        lock.withLock { states[id] }
    }

    /// Every state of the upload `id` from now on, its current one first.
    public func updates(for id: String) -> AsyncStream<UploadState> {
        AsyncStream { continuation in
            let key = UUID()
            let current = lock.withLock { () -> UploadState? in
                observers[id, default: [:]][key] = continuation
                return states[id]
            }
            if let current { continuation.yield(current) }
            continuation.onTermination = { [weak self] _ in
                self?.lock.withLock { _ = self?.observers[id]?.removeValue(forKey: key) }
            }
        }
    }

    /// The app delegate's `handleEventsForBackgroundURLSession` handler: called, on the main queue, once the session
    /// has delivered what happened while the app was suspended or gone.
    public func handleEvents(completionHandler: @escaping @Sendable () -> Void) {
        lock.withLock { eventsCompletion = completionHandler }
    }

    /// Picks up the tasks the session already runs, an earlier process's included.
    public func restore() async {
        guard let session = lock.withLock({ session }) else { return }
        for (task, description) in await session.runningTasks() {
            guard let job = description.flatMap(Self.job(from:)) else { continue }
            let known = lock.withLock { () -> Bool in
                if tasks[job.id] != nil { return true }
                jobs[job.id] = job
                tasks[job.id] = task
                taskIDs[task.taskIdentifier] = job.id
                return false
            }
            if !known {
                set(job.id, .uploading(TransferProgress(direction: .upload, completedBytes: 0, totalBytes: Self.size(of: job.file))))
            }
        }
    }

    // MARK: - What the session tells

    /// The task sent `bytes` of `expected` so far.
    public func sent(task: Int, bytes: Int64, of expected: Int64) {
        guard let job = lock.withLock({ taskIDs[task].flatMap { jobs[$0] } }) else { return }
        let total = expected > 0 ? expected : Self.size(of: job.file)
        set(job.id, .uploading(TransferProgress(direction: .upload, completedBytes: bytes, totalBytes: total)))
    }

    /// The task received part of storage's answer.
    public func received(task: Int, data: Data) {
        lock.withLock {
            let kept = bodies[task, default: Data()]
            guard kept.count < Self.bodyLimit else { return }
            bodies[task] = kept + data.prefix(Self.bodyLimit - kept.count)
        }
    }

    /// The task ended: with storage's `status` (and `Retry-After`), or with no answer (`error`). `description` is the
    /// task's own, which names the upload when this process did not start it.
    public func completed(task: Int, description: String?, status: Int?, retryAfter: String?, error: (any Error)?) {
        let found = lock.withLock { () -> (Job, Data?, Bool)? in
            let body = bodies.removeValue(forKey: task)
            let known = taskIDs.removeValue(forKey: task).flatMap { jobs[$0] }
            guard let job = known ?? description.flatMap(Self.job(from:)) else { return nil }
            if tasks[job.id]?.taskIdentifier == task || known == nil { tasks[job.id] = nil }
            jobs[job.id] = job
            return (job, body, cancelled.contains(job.id))
        }
        guard let found else { return }
        let (job, body, wasCancelled) = found

        let outcome: UploadAttemptOutcome
        if wasCancelled || (error as? URLError)?.code == .cancelled && status == nil {
            outcome = .cancelled
        } else if let status {
            let text = body.map { String(decoding: $0, as: UTF8.self) } ?? ""
            outcome = .response(status: status, body: text, retryAfter: retryAfter.flatMap(Int.init).map { .seconds($0) })
        } else {
            outcome = .noAnswer
        }

        switch policy.decide(outcome, attempt: job.attempt, resigns: job.resigns, freshSignature: job.freshSignature) {
        case .succeeded:
            lock.withLock { _ = jobs.removeValue(forKey: job.id) }
            set(job.id, .succeeded)
        case .resign:
            resign(job)
        case let .retry(after):
            var next = job
            next.freshSignature = false
            start(next, after: after)
        case let .failed(failure):
            set(job.id, .failed(failure))
        case .cancelled:
            lock.withLock { _ = jobs.removeValue(forKey: job.id) }
            set(job.id, .cancelled)
        }
    }

    /// The session delivered every event it held for the app.
    public func finishedEvents() {
        guard let completion = lock.withLock({ () -> (@Sendable () -> Void)? in
            defer { eventsCompletion = nil }
            return eventsCompletion
        }) else { return }
        DispatchQueue.main.async { completion() }
    }

    // MARK: - Attempts

    /// Signs first when the job has no signature or it is about to expire, else starts the attempt.
    private func begin(_ job: Job) {
        guard FileManager.default.fileExists(atPath: job.file.path) else {
            lock.withLock { jobs[job.id] = job }
            set(job.id, .failed(.fileMissing))
            return
        }
        if let signed = job.signed, !policy.needsResign(signed, now: now()) {
            start(job)
        } else {
            resign(job)
        }
    }

    /// Asks `sign` for a fresh signature, then starts the next attempt at once.
    private func resign(_ job: Job) {
        lock.withLock { jobs[job.id] = job }
        set(job.id, .resigning)
        let task = Task { [sign] in
            do {
                let signed = try await sign(job.id)
                guard !self.isCancelled(job.id) else { return }
                var next = job
                next.signed = signed
                next.resigns += 1
                next.freshSignature = true
                self.start(next)
            } catch {
                guard !self.isCancelled(job.id) else { return }
                self.set(job.id, .failed(.signing(String(describing: error))))
            }
        }
        lock.withLock { signing[job.id] = task }
    }

    /// The next attempt: a task that sends the file, now, or not before `wait` from now.
    private func start(_ job: Job, after wait: Duration? = nil) {
        var job = job
        job.attempt += 1
        guard let signed = job.signed, let session = lock.withLock({ session }) else { return }
        guard FileManager.default.fileExists(atPath: job.file.path) else {
            lock.withLock { jobs[job.id] = job }
            set(job.id, .failed(.fileMissing))
            return
        }
        var request = URLRequest(url: signed.url)
        request.httpMethod = signed.method
        for (name, value) in signed.headers {
            request.setValue(value, forHTTPHeaderField: name)
        }
        let beginDate = wait.map { now().addingTimeInterval(UploadPolicy.seconds($0)) }
        let description = (try? JSONEncoder().encode(job)).map { String(decoding: $0, as: UTF8.self) } ?? ""
        let task = session.uploadTask(with: request, fromFile: job.file, description: description, earliestBeginDate: beginDate)
        let stillWanted = lock.withLock { () -> Bool in
            jobs[job.id] = job
            signing[job.id] = nil
            guard !cancelled.contains(job.id) else { return false }
            tasks[job.id] = task
            taskIDs[task.taskIdentifier] = job.id
            return true
        }
        guard stillWanted else {
            set(job.id, .cancelled)
            return
        }
        if let beginDate {
            set(job.id, .waitingToRetry(attempt: job.attempt, at: beginDate))
        } else {
            set(job.id, .uploading(TransferProgress(direction: .upload, completedBytes: 0, totalBytes: Self.size(of: job.file))))
        }
        task.resume()
    }

    private func isCancelled(_ id: String) -> Bool {
        lock.withLock { cancelled.contains(id) }
    }

    private func set(_ id: String, _ state: UploadState) {
        let continuations = lock.withLock { () -> [AsyncStream<UploadState>.Continuation] in
            states[id] = state
            return observers[id].map { Array($0.values) } ?? []
        }
        continuations.forEach { $0.yield(state) }
    }

    static func job(from description: String) -> Job? {
        try? JSONDecoder().decode(Job.self, from: Data(description.utf8))
    }

    static func size(of file: URL) -> Int64? {
        (try? FileManager.default.attributesOfItem(atPath: file.path)[.size] as? NSNumber)?.int64Value
    }
}

/// A `URLSession` as a `BackgroundUploadSession`.
final class URLSessionUploadSession: BackgroundUploadSession, @unchecked Sendable {
    let session: URLSession

    init(session: URLSession) {
        self.session = session
    }

    func uploadTask(with request: URLRequest, fromFile file: URL, description: String, earliestBeginDate: Date?) -> any BackgroundUploadTask {
        let task = session.uploadTask(with: request, fromFile: file)
        task.taskDescription = description
        task.earliestBeginDate = earliestBeginDate
        return task
    }

    func runningTasks() async -> [(task: any BackgroundUploadTask, description: String?)] {
        await session.allTasks.map { (task: $0, description: $0.taskDescription) }
    }
}

/// The session's delegate: hands each event to the uploader.
final class BackgroundUploadDelegate: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    private weak var uploader: BackgroundUploader?

    init(uploader: BackgroundUploader) {
        self.uploader = uploader
    }

    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        didSendBodyData bytesSent: Int64,
        totalBytesSent: Int64,
        totalBytesExpectedToSend: Int64
    ) {
        uploader?.sent(task: task.taskIdentifier, bytes: totalBytesSent, of: totalBytesExpectedToSend)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        uploader?.received(task: dataTask.taskIdentifier, data: data)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: (any Error)?) {
        let response = task.response as? HTTPURLResponse
        uploader?.completed(
            task: task.taskIdentifier,
            description: task.taskDescription,
            status: response?.statusCode,
            retryAfter: response?.value(forHTTPHeaderField: "Retry-After"),
            error: error
        )
    }

    func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
        uploader?.finishedEvents()
    }
}
