import XCTest
import Security
@testable import App

final class NativeCredentialTests: XCTestCase {
    func testCallbacksRequireExactOriginStateTransportAndSingleCode() {
        let state = String(repeating: "a", count: 64)
        let code = String(repeating: "b", count: 64)
        let valid = "readfox://auth-complete?code=\(code)&state=\(state)&transport=device-v1"
        XCTAssertNotNil(NativeAuthCallback.parse(URL(string: valid)!, challenge: state, deletion: false))
        for raw in [valid + "&code=\(code)", valid + "#fragment", valid.replacingOccurrences(of: "auth-complete", with: "auth-complete.evil"), valid.replacingOccurrences(of: "device-v1", with: "cookie")] {
            XCTAssertNil(NativeAuthCallback.parse(URL(string: raw)!, challenge: state, deletion: false))
        }
        XCTAssertNil(NativeAuthCallback.parse(URL(string: valid)!, challenge: code, deletion: false))
        XCTAssertFalse(NativeAuthCallback.trustedLocal(URL(string: "https://readfox.app")))
        XCTAssertFalse(NativeAuthCallback.trustedLocal(URL(string: "capacitor://localhost.evil")))
        XCTAssertTrue(NativeAuthCallback.trustedLocal(URL(string: "capacitor://localhost/login")))
    }
    func testKeychainRoundTripDeviceOnlyAndReinstallClearing() throws {
        let bundle = "app.readfox.tests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: bundle)!
        defer { defaults.removePersistentDomain(forName: bundle) }
        let issuer = "https://readfox.app"
        let store = try NativeCredentialStore(issuer: issuer, bundle: bundle, defaults: defaults)
        defer { try? store.clear() }
        XCTAssertNil(try store.read())
        let value = DeviceCredentials(accessToken: "rfna_" + String(repeating: "a", count: 64), refreshToken: "rfnr_" + String(repeating: "b", count: 64), accessExpiresAt: 300000, expiresAt: 3000000)
        try store.write(value)
        XCTAssertEqual(try store.read()?.refreshToken, value.refreshToken)
        XCTAssertNil(value.publicValue["refreshToken"])
        var attributes: CFTypeRef?
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "\(bundle).native.\(issuer)", kSecReturnAttributes as String: true]
        XCTAssertEqual(SecItemCopyMatching(query as CFDictionary, &attributes),errSecSuccess)
        XCTAssertEqual((attributes as? [String: Any])?[kSecAttrAccessible as String] as? String,kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly as String)
        defaults.removePersistentDomain(forName: bundle)
        let reinstalled = try NativeCredentialStore(issuer: issuer,bundle: bundle,defaults: defaults)
        XCTAssertNil(try reinstalled.read())
    }
}

extension NativeCredentialTests {
    func testOldCredentialsDecodeWithoutAnOfflineReceipt() throws {
        let old = DeviceCredentials(accessToken: "rfna_" + String(repeating: "a", count: 64), refreshToken: "rfnr_" + String(repeating: "b", count: 64), accessExpiresAt: 300000, expiresAt: 3000000)
        var object = try JSONSerialization.jsonObject(with: JSONEncoder().encode(old)) as! [String: Any]
        object.removeValue(forKey: "userId")
        let decoded = try JSONDecoder().decode(DeviceCredentials.self, from: JSONSerialization.data(withJSONObject: object))
        XCTAssertNil(decoded.userId)
        var verified = decoded
        verified.userId = "account-a"
        XCTAssertEqual(try JSONDecoder().decode(DeviceCredentials.self, from: JSONEncoder().encode(verified)).userId, "account-a")
        XCTAssertNil(verified.publicValue["userId"])
    }
}
