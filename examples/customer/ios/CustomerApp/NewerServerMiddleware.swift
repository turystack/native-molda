import Foundation
import MoldaRuntime

/// Answers the sessions list as a newer server would: one session signed in with a method this build does
/// not know (`passkey`) from a client it does not know (`kiosk`). The open enums decode them as `unknown`,
/// and the screen draws the neutral words. Only installed when the launch environment asks for it.
struct NewerServerMiddleware: Middleware {
    func intercept(_ request: HTTPRequest, next: MiddlewareNext) async throws -> HTTPResponse {
        var response = try await next(request)
        guard request.method == .get, request.path.hasSuffix("/customer/sessions"), response.isSuccess else { return response }
        guard var text = String(data: response.body, encoding: .utf8) else { return response }
        text = text.replacingOccurrences(of: #""method":"code""#, with: #""method":"passkey""#)
        text = text.replacingOccurrences(of: #""client":"console","created_at":"2026-09-03"#, with: #""client":"kiosk","created_at":"2026-09-03"#)
        response.body = Data(text.utf8)
        return response
    }
}
