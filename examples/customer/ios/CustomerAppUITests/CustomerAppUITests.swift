import XCTest

/// The customer app against the live Design mock: every test resets the mock, sets the scenario it needs,
/// launches the app pointed at it and drives the screens the way a person would.
///
/// `MOLDA_EXAMPLE_API_URL` is where the mock listens (xcodebuild passes it as `TEST_RUNNER_MOLDA_EXAMPLE_API_URL`);
/// `MOLDA_EXAMPLE_SCREENSHOTS` is the folder the stills go to (see `capture(_:)`).
final class CustomerAppUITests: XCTestCase {
    private var app: XCUIApplication!

    private var apiURL: String {
        ProcessInfo.processInfo.environment["MOLDA_EXAMPLE_API_URL"] ?? "http://127.0.0.1:4517"
    }

    override func setUpWithError() throws {
        continueAfterFailure = false
        try mock("/__design/reset")
    }

    override func tearDownWithError() throws {
        // The next test's launch() ends this app; the mock goes back to its seed for it.
        try mock("/__design/reset")
    }

    // MARK: Flows

    @MainActor
    func test01ProfileLoadsAndShowsIssuesUnderTheirFields() throws {
        launch()
        let name = app.textFields["profile.name"]
        XCTAssertTrue(name.waitForExistence(timeout: 15), "the profile form never drew")
        XCTAssertEqual(name.value as? String, "Ana Ribeiro", "the name field is not the mock's profile")
        XCTAssertTrue(app.staticTexts["ana@acme.com.br"].exists)
        capture("ios-01-profile-loaded")

        replaceText(in: name, with: "A")
        let phone = app.textFields["profile.phone"]
        replaceText(in: phone, with: "12345")
        tap("profile.save")

        // Validation.safeParse found them before any request: too_small under the name, invalid_format under the phone.
        XCTAssertTrue(app.staticTexts["Too short or too small"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["Wrong format"].exists)
        capture("ios-02-profile-field-issues")

        replaceText(in: name, with: "Ana Ribeiro Lima")
        replaceText(in: phone, with: "+5511998877665")
        tap("profile.save")
        XCTAssertTrue(app.staticTexts["Profile saved"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.staticTexts["Too short or too small"].exists)
        capture("ios-03-profile-saved")
    }

    @MainActor
    func test02SessionsListAndARevokeThatRefreshesIt() throws {
        launch()
        openTab("tab.sessions", label: "Sessions")
        let rows = app.descendants(matching: .any).matching(identifier: "sessions.row")
        XCTAssertTrue(rows.firstMatch.waitForExistence(timeout: 15), "the sessions never drew")
        XCTAssertEqual(rows.count, 2)
        XCTAssertTrue(app.staticTexts["This device"].exists)
        // The method and client values through the app's words: "code" is "One-time code".
        XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "One-time code")).firstMatch.exists)
        capture("ios-04-sessions-list")

        tap("sessions.revoke")
        // The mutation invalidates `session`: the list is fetched again and the revoked one is gone.
        let refreshed = NSPredicate { _, _ in rows.count == 1 }
        wait(for: [XCTNSPredicateExpectation(predicate: refreshed, object: nil)], timeout: 10)
        XCTAssertFalse(app.buttons["sessions.revoke"].exists)
        capture("ios-05-sessions-after-revoke")
    }

    @MainActor
    func test03PasswordChangeShowsTheCatalogueCode() throws {
        // The mock's `denied` answer: 400 iam.current_password_incorrect.
        try mock("/__design/scenario", body: ["operationId": "post_customer_profile_change_password", "scenario": "denied"])
        launch()
        openTab("tab.security", label: "Security")

        let current = app.secureTextFields["password.current"]
        XCTAssertTrue(current.waitForExistence(timeout: 10))
        focus(current)
        current.typeText("wrong password")
        let newPassword = app.secureTextFields["password.new"]
        focus(newPassword)
        newPassword.typeText("short")
        tap("password.submit")
        XCTAssertTrue(text(containing: "Too short or too small").waitForExistence(timeout: 5), "the password issue is not under its field")

        replaceText(in: newPassword, with: "Correct horse 42")
        tap("password.submit")

        // PostCustomerProfileChangePasswordErrorCode.iamCurrentPasswordIncorrect, in the app's words.
        XCTAssertTrue(app.staticTexts["The current password is not right."].waitForExistence(timeout: 10))
        capture("ios-06-password-4xx")
    }

    @MainActor
    func test04VerificationCode() throws {
        launch()
        openTab("tab.security", label: "Security")
        let send = app.buttons["verification.send"]
        scrollUntilHittable(send)
        send.tap()
        XCTAssertTrue(app.staticTexts["Code sent"].waitForExistence(timeout: 10))

        let verify = app.buttons["verification.verify"]
        scrollUntilHittable(verify)
        let code = app.textFields["verification.code"]
        code.tap()
        code.typeText("123")
        verify.tap()
        XCTAssertTrue(text(containing: "Too short or too small").waitForExistence(timeout: 5), "the code issue is not under the field")
        capture("ios-07-verification-issue", scroll: .toBottom)

        code.tap()
        code.typeText("456")
        verify.tap()
        XCTAssertTrue(app.staticTexts["Contact verified"].waitForExistence(timeout: 10))
        capture("ios-08-verification-verified", scroll: .toBottom)
    }

    @MainActor
    func test05ValuesANewerServerSendsReadAsOther() throws {
        launch(newerServer: true)
        openTab("tab.sessions", label: "Sessions")
        let rows = app.descendants(matching: .any).matching(identifier: "sessions.row")
        XCTAssertTrue(rows.firstMatch.waitForExistence(timeout: 15))
        // `passkey` and `kiosk` are not in this build: both read the neutral words, never the raw value.
        XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "Other · Other")).firstMatch.exists)
        XCTAssertFalse(app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "passkey")).firstMatch.exists)
        capture("ios-09-unknown-values")
    }

    @MainActor
    func test06SessionExpiredShowsSignedOut() throws {
        // The sessions read answers 401 access.unauthorized: QueryClient calls sessionExpired once.
        try mock("/__design/scenario", body: ["operationId": "get_customer_sessions", "scenario": "error"])
        launch()
        XCTAssertTrue(app.textFields["profile.name"].waitForExistence(timeout: 15))
        openTab("tab.sessions", label: "Sessions")
        XCTAssertTrue(app.buttons["signedOut.signIn"].waitForExistence(timeout: 10), "the signed-out screen never showed")
        XCTAssertTrue(app.staticTexts["Your session ended. Sign in again to go on."].exists)
        capture("ios-10-signed-out")

        try mock("/__design/reset")
        app.buttons["signedOut.signIn"].tap()
        // Back on the tab it left, the sessions read is fetched again and answers.
        XCTAssertTrue(app.descendants(matching: .any).matching(identifier: "sessions.row").firstMatch.waitForExistence(timeout: 15), "signing in again did not bring the sessions back")
    }

    // MARK: Helpers

    @MainActor
    private func launch(newerServer: Bool = false) {
        app = XCUIApplication()
        app.launchEnvironment["MOLDA_EXAMPLE_API_URL"] = apiURL
        if newerServer { app.launchEnvironment["MOLDA_EXAMPLE_NEWER_SERVER"] = "1" }
        app.launch()
    }

    /// A text that holds `fragment`: a field with two issues shows them in one label, one per line.
    @MainActor
    private func text(containing fragment: String) -> XCUIElement {
        app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", fragment)).firstMatch
    }

    @MainActor
    private func openTab(_ identifier: String, label: String) {
        let byIdentifier = app.buttons[identifier]
        if byIdentifier.waitForExistence(timeout: 5) {
            byIdentifier.tap()
        } else {
            app.tabBars.buttons[label].tap()
        }
    }

    @MainActor
    private func tap(_ identifier: String) {
        let button = app.buttons[identifier]
        XCTAssertTrue(button.waitForExistence(timeout: 10), "no button \(identifier)")
        scrollUntilHittable(button)
        button.tap()
    }

    @MainActor
    private func scrollUntilHittable(_ element: XCUIElement) {
        var attempts = 0
        while !element.isHittable && attempts < 6 {
            app.swipeUp()
            attempts += 1
        }
    }

    /// Taps until the field holds the keyboard: a tap right after a tab switch can land before the field takes focus.
    @MainActor
    private func focus(_ field: XCUIElement) {
        for _ in 0..<4 {
            // A field under the navigation bar takes no tap: bring the page back to its top first.
            if field.frame.minY < 120 { app.swipeDown() }
            field.tap()
            if (field.value(forKey: "hasKeyboardFocus") as? Bool) == true { return }
            RunLoop.current.run(until: Date().addingTimeInterval(0.5))
        }
    }

    @MainActor
    private func replaceText(in field: XCUIElement, with text: String) {
        scrollUntilHittable(field)
        focus(field)
        let current = (field.value as? String) ?? ""
        if !current.isEmpty, current != field.placeholderValue {
            field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: current.count))
        }
        field.typeText(text)
    }

    /// A still of the simulator. Under `run.mjs` the test asks for it with a `<name>.request` file and the script
    /// takes it with `xcrun simctl io <device> screenshot`; alone, it falls back to XCUIScreen's own capture.
    @MainActor
    private func capture(_ name: String, scroll: Scroll = .toTop) {
        // The keyboard's first-use tip, then the keyboard itself (any scroll dismisses it), out of the still.
        let tip = app.buttons["Continue"]
        if tip.exists { tip.tap() }
        switch scroll {
        case .toTop: app.swipeDown(); app.swipeDown()
        case .toBottom: app.swipeUp(); app.swipeUp()
        }
        guard let folder = ProcessInfo.processInfo.environment["MOLDA_EXAMPLE_SCREENSHOTS"] else { return }
        let directory = URL(fileURLWithPath: folder)
        let still = directory.appendingPathComponent("\(name).png")
        let request = directory.appendingPathComponent("\(name).request")
        try? FileManager.default.removeItem(at: still)
        FileManager.default.createFile(atPath: request.path, contents: Data())
        let deadline = Date().addingTimeInterval(15)
        while Date() < deadline {
            if FileManager.default.fileExists(atPath: still.path), !FileManager.default.fileExists(atPath: request.path) { return }
            RunLoop.current.run(until: Date().addingTimeInterval(0.2))
        }
        try? FileManager.default.removeItem(at: request)
        try? XCUIScreen.main.screenshot().pngRepresentation.write(to: still)
    }

    /// A control call to the mock (`/__design/reset`, `/__design/scenario`), waited for.
    private func mock(_ path: String, body: [String: String]? = nil) throws {
        var request = URLRequest(url: URL(string: apiURL + path)!)
        request.httpMethod = "POST"
        if let body {
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
            request.setValue("application/json", forHTTPHeaderField: "content-type")
        }
        let done = DispatchSemaphore(value: 0)
        let status = StatusBox()
        URLSession.shared.dataTask(with: request) { _, response, _ in
            status.value = (response as? HTTPURLResponse)?.statusCode ?? 0
            done.signal()
        }.resume()
        _ = done.wait(timeout: .now() + 10)
        XCTAssertEqual(status.value, 204, "the mock refused \(path) \(body ?? [:])")
    }
}

private enum Scroll {
    case toTop, toBottom
}

private final class StatusBox: @unchecked Sendable {
    var value = 0
}
