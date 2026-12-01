import Foundation
import UIKit
import Security
import CryptoKit
import Capacitor
import AuthenticationServices
import os.signpost

struct DeviceCredentials: Codable {
    let accessToken: String
    let refreshToken: String
    let accessExpiresAt: Double
    let expiresAt: Double
    var userId: String? = nil

    var valid: Bool {
        accessToken.range(of: "^rfna_[a-f0-9]{64}$", options: .regularExpression) != nil &&
        refreshToken.range(of: "^rfnr_[a-f0-9]{64}$", options: .regularExpression) != nil &&
        accessExpiresAt.isFinite && expiresAt.isFinite && accessExpiresAt <= expiresAt
    }
    var publicValue: [String: Any] {
        ["accessToken": accessToken, "accessExpiresAt": accessExpiresAt]
    }
}

enum CredentialFailure: Error { case required, unavailable }

final class NativeCredentialStore {
    private let service: String
    private let defaults: UserDefaults
    private var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
         kSecAttrAccount as String: "device-v1"]
    }
    init(issuer: String, bundle: String = Bundle.main.bundleIdentifier ?? "app.readfox.ios", defaults: UserDefaults = .standard) throws {
        self.service = "\(bundle).native.\(issuer)"
        self.defaults = defaults
        let marker = "\(service).installed"
        if !defaults.bool(forKey: marker) {
            try clear()
            defaults.set(true, forKey: marker)
        }
    }
    func read() throws -> DeviceCredentials? {
        var attributes = query
        attributes[kSecReturnData as String] = true
        attributes[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(attributes as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = result as? Data,
              let value = try? JSONDecoder().decode(DeviceCredentials.self, from: data), value.valid
        else { throw CredentialFailure.required }
        return value
    }
    func write(_ value: DeviceCredentials) throws {
        guard value.valid else { throw CredentialFailure.required }
        let data = try JSONEncoder().encode(value)
        let status = SecItemUpdate(query as CFDictionary, [kSecValueData as String: data] as CFDictionary)
        if status == errSecItemNotFound {
            var attributes = query
            attributes[kSecValueData as String] = data
            attributes[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            guard SecItemAdd(attributes as CFDictionary, nil) == errSecSuccess else { throw CredentialFailure.required }
        } else if status != errSecSuccess { throw CredentialFailure.required }
    }
    func clear() throws {
        let status = SecItemDelete(query as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw CredentialFailure.required }
    }
}

final class NativeNoRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

enum NativeAuthCallback {
    static func parse(_ url: URL, challenge: String, deletion: Bool) -> (code: String?, deleted: Bool)? {
        guard url.scheme == "readfox", url.host == "auth-complete", url.path.isEmpty,
              url.port == nil, url.user == nil, url.password == nil, url.fragment == nil,
              let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems,
              Set(items.map(\.name)).count == items.count,
              items.first(where: { $0.name == "state" })?.value == challenge,
              items.first(where: { $0.name == "transport" })?.value == "device-v1" else { return nil }
        if deletion, Set(items.map(\.name)) == Set(["deleted", "state", "transport"]),
           items.first(where: { $0.name == "deleted" })?.value == "1" { return (nil, true) }
        guard Set(items.map(\.name)) == Set(["code", "state", "transport"]),
              let code = items.first(where: { $0.name == "code" })?.value,
              code.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil else { return nil }
        return (code, false)
    }
    static func trustedLocal(_ url: URL?) -> Bool {
        guard let url else { return false }
        return url.scheme == "capacitor" && url.host == "localhost" && url.port == nil && url.user == nil && url.password == nil
    }
}

@objc(NativeCredentialPlugin)
final class NativeCredentialPlugin: CAPPlugin, CAPBridgedPlugin, ASWebAuthenticationPresentationContextProviding {
    let identifier = "NativeCredentialPlugin"
    let jsName = "NativeCredentials"
    let pluginMethods: [CAPPluginMethod] = [CAPPluginMethod(name: "authenticate", returnType: CAPPluginReturnPromise),
                         CAPPluginMethod(name: "access", returnType: CAPPluginReturnPromise),
                         CAPPluginMethod(name: "clear", returnType: CAPPluginReturnPromise),
                         CAPPluginMethod(name: "identity", returnType: CAPPluginReturnPromise),
                         CAPPluginMethod(name: "verifyIdentity", returnType: CAPPluginReturnPromise),
                         CAPPluginMethod(name: "ready", returnType: CAPPluginReturnPromise),
                         CAPPluginMethod(name: "takeLaunchURL", returnType: CAPPluginReturnPromise)]
    private var authentication: ASWebAuthenticationSession?
    private var readyCall: CAPPluginCall?
    private var readyFrame: CADisplayLink?
    private var refresh: Task<DeviceCredentials, Error>?
    private var epoch = 0
    private var store: NativeCredentialStore?
    private let noRedirect = NativeNoRedirect()
    private lazy var transport: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpCookieStorage = nil
        configuration.httpShouldSetCookies = false
        configuration.urlCache = nil
        configuration.timeoutIntervalForRequest = 20
        return URLSession(configuration: configuration, delegate: noRedirect, delegateQueue: nil)
    }()
    private var issuer: String? {
        guard let raw = Bundle.main.object(forInfoDictionaryKey: "ReadfoxNativeIssuer") as? String,
              ["https://readfox.app", "https://test.readfox.app"].contains(raw) else { return nil }
        return raw
    }
    private func vault() throws -> NativeCredentialStore {
        guard let issuer else { throw CredentialFailure.unavailable }
        if let store { return store }
        let value = try NativeCredentialStore(issuer: issuer)
        store = value
        return value
    }
    private func trusted() -> Bool { NativeAuthCallback.trustedLocal(bridge?.webView?.url) && issuer != nil }
    private func fail(_ call: CAPPluginCall, _ error: Error) {
        let required = (error as? CredentialFailure) == .required
        call.reject(required ? "Sign-in required" : "Authentication unavailable", required ? "authentication_required" : "authentication_unavailable")
    }
    private func request(_ path: String, headers: [String: String] = [:], body: [String: String] = [:], method: String = "POST") async throws -> Data {
        guard let issuer, let url = URL(string: issuer + path) else { throw CredentialFailure.unavailable }
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.setValue("capacitor://localhost", forHTTPHeaderField: "Origin")
        request.setValue("device-v1", forHTTPHeaderField: "x-readfox-auth-transport")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        headers.forEach { request.setValue($1, forHTTPHeaderField: $0) }
        if method == "POST" { request.httpBody = try JSONSerialization.data(withJSONObject: body) }
        let (data, response): (Data, URLResponse) = try await withCheckedThrowingContinuation { continuation in
            transport.dataTask(with: request) { data, response, error in
                if let error {
                    let code = (error as? URLError)?.code
                    let unsent: [URLError.Code] = [.notConnectedToInternet, .cannotFindHost, .cannotConnectToHost, .dnsLookupFailed]
                    continuation.resume(throwing: code.map { unsent.contains($0) } == true ? CredentialFailure.unavailable : error)
                }
                else if let data, let response { continuation.resume(returning: (data, response)) }
                else { continuation.resume(throwing: CredentialFailure.unavailable) }
            }.resume()
        }
        guard let http = response as? HTTPURLResponse, http.url == url else { throw CredentialFailure.unavailable }
        if http.statusCode == 401 || http.statusCode == 403 { throw CredentialFailure.required }
        guard http.statusCode == 200, data.count < 16384 else { throw CredentialFailure.unavailable }
        return data
    }
    @objc func access(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard self.trusted(), self.authentication == nil else { self.fail(call, CredentialFailure.unavailable); return }
            let epoch = self.epoch
            Task { @MainActor in
                do {
                    let value: DeviceCredentials
                    if let task = self.refresh { value = try await task.value }
                    else {
                        guard let stored = try self.vault().read(), stored.expiresAt > Date().timeIntervalSince1970 * 1000 else { throw CredentialFailure.required }
                        if stored.accessExpiresAt > Date().timeIntervalSince1970 * 1000 + 30000 && call.getBool("force") != true { value = stored }
                        else {
                            let task = Task { @MainActor () throws -> DeviceCredentials in
                                do {
                                    let data = try await self.request("/api/native-session/refresh", body: ["refreshToken": stored.refreshToken])
                                    var rotated = try JSONDecoder().decode(DeviceCredentials.self, from: data)
                                    rotated.userId = stored.userId
                                    guard epoch == self.epoch else { throw CredentialFailure.required }
                                    try self.vault().write(rotated)
                                    return rotated
                                } catch CredentialFailure.unavailable {
                                    throw CredentialFailure.unavailable
                                } catch {
                                    if epoch == self.epoch { try? self.vault().clear() }
                                    throw CredentialFailure.required
                                }
                            }
                            self.refresh = task
                            defer { if epoch == self.epoch { self.refresh = nil } }
                            value = try await task.value
                        }
                    }
                    guard epoch == self.epoch, self.trusted() else { throw CredentialFailure.unavailable }
                    call.resolve(value.publicValue.merging(["issuer": self.issuer!]) { _, new in new })
                } catch { self.fail(call,error) }
            }
        }
    }
    @objc func identity(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard self.trusted() else { self.fail(call, CredentialFailure.unavailable); return }
            do {
                guard let value = try self.vault().read(),
                      value.expiresAt > Date().timeIntervalSince1970 * 1000 else { call.resolve(); return }
                var receipt: [String: Any] = ["hasCredentials": true, "issuer": self.issuer!]
                if let userId = value.userId, !userId.isEmpty { receipt["userId"] = userId }
                call.resolve(receipt)
            } catch { self.fail(call, error) }
        }
    }
    @objc func verifyIdentity(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard self.trusted() else { self.fail(call, CredentialFailure.unavailable); return }
            let epoch = self.epoch
            Task { @MainActor in
                do {
                    guard var value = try self.vault().read() else { throw CredentialFailure.required }
                    let data = try await self.request("/api/native-session", headers: ["Authorization": "Bearer \(value.accessToken)"], method: "GET")
                    let profile = try JSONSerialization.jsonObject(with: data) as? [String: Any]
                    guard let user = profile?["user"] as? [String: Any],
                          let userId = user["id"] as? String, !userId.isEmpty,
                          epoch == self.epoch, self.trusted(),
                          let current = try self.vault().read(), current.refreshToken == value.refreshToken
                    else { throw CredentialFailure.unavailable }
                    value.userId = userId
                    try self.vault().write(value)
                    call.resolve()
                } catch { self.fail(call, error) }
            }
        }
    }
    @objc func takeLaunchURL(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard self.trusted() else { self.fail(call, CredentialFailure.unavailable); return }
            ReadfoxLaunch.acceptsInitialURL = false
            let url = ReadfoxLaunch.initialURL
            ReadfoxLaunch.initialURL = nil
            call.resolve(url.map { ["url": $0] } ?? [:])
        }
    }
    @objc func ready(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard self.trusted() else { self.fail(call, CredentialFailure.unavailable); return }
            os_signpost(.event, log: ReadfoxLaunch.log, name: "StartupHydrated")
            self.bridge?.webView?.evaluateJavaScript("document.querySelector('[data-testid=native-welcome], [data-startup-usable], [data-testid=native-account-entry]') !== null") { result, _ in
                guard result as? Bool == true else { call.resolve(); return }
                guard self.readyCall == nil else { call.resolve(); return }
                self.readyCall = call
                let frame = CADisplayLink(target: self, selector: #selector(self.startupFrame(_:)))
                self.readyFrame = frame
                frame.add(to: .main, forMode: .common)
            }
        }
    }
    @objc private func startupFrame(_ frame: CADisplayLink) {
        frame.invalidate()
        readyFrame = nil
        os_signpost(.event, log: ReadfoxLaunch.log, name: "UsableFrame")
        readyCall?.resolve()
        readyCall = nil
    }
    @objc func authenticate(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard self.trusted(), self.authentication == nil,
                  let intent = call.getString("intent"), ["login","register","reset","oidc","mfa","delete"].contains(intent),
                  let issuer = self.issuer else { self.fail(call,CredentialFailure.unavailable); return }
            var bytes = [UInt8](repeating: 0, count: 32)
            guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else { self.fail(call,CredentialFailure.unavailable); return }
            let verifier = bytes.map { String(format: "%02x",$0) }.joined()
            let challenge = SHA256.hash(data: Data(verifier.utf8)).map { String(format: "%02x",$0) }.joined()
            if var old = try? self.vault().read() { old.userId = nil; try? self.vault().write(old) }
            self.epoch += 1
            self.refresh?.cancel()
            self.refresh = nil
            let epoch = self.epoch
            var url = URLComponents(string: issuer + "/app-auth")!
            url.queryItems = [URLQueryItem(name: "challenge", value: challenge), URLQueryItem(name: "transport", value: "device-v1"), URLQueryItem(name: "intent", value: intent)]
            let startedAt = Date()
            let session = ASWebAuthenticationSession(url: url.url!, callbackURLScheme: "readfox") { callback, error in
                Task { @MainActor in
                    defer { if epoch == self.epoch { self.authentication = nil } }
                    if (error as? ASWebAuthenticationSessionError)?.code == .canceledLogin { call.resolve(["authenticated": false]); return }
                    guard epoch == self.epoch, self.trusted(), Date().timeIntervalSince(startedAt) < 900,
                          let callback, let parsed = NativeAuthCallback.parse(callback, challenge: challenge, deletion: intent == "delete")
                    else { self.fail(call,CredentialFailure.unavailable); return }
                    do {
                        if parsed.deleted {
                            self.authentication = nil
                            self.epoch += 1
                            try self.vault().clear()
                            call.resolve(["authenticated": false, "deleted": true])
                            return
                        }
                        let data = try await self.request("/api/auth/native-auth/redeem", headers: ["x-readfox-auth-code": parsed.code!, "x-readfox-auth-verifier": verifier])
                        let credentials = try JSONDecoder().decode(DeviceCredentials.self, from: data)
                        guard epoch == self.epoch, self.trusted() else { throw CredentialFailure.required }
                        let prior = try? self.vault().read()
                        try self.vault().write(credentials)
                        call.resolve(["authenticated": true])
                        if let prior { Task { _ = try? await self.request("/api/native-session/revoke", body: ["refreshToken": prior.refreshToken]) } }
                    } catch {
                        if epoch == self.epoch { try? self.vault().clear() }
                        self.fail(call,CredentialFailure.required)
                    }
                }
            }
            session.presentationContextProvider = self
            self.authentication = session
            if !session.start() { self.authentication = nil; self.fail(call,CredentialFailure.unavailable) }
        }
    }
    @objc func clear(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard self.trusted() else { self.fail(call,CredentialFailure.unavailable); return }
            self.epoch += 1
            self.authentication?.cancel()
            self.authentication = nil
            self.refresh?.cancel()
            self.refresh = nil
            do {
                let saved = try? self.vault().read()
                try self.vault().clear()
                call.resolve()
                if let saved { Task { _ = try? await self.request("/api/native-session/revoke", body: ["refreshToken": saved.refreshToken]) } }
            } catch { self.fail(call,error) }
        }
    }
    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        bridge?.viewController?.view.window ?? ASPresentationAnchor()
    }
}
