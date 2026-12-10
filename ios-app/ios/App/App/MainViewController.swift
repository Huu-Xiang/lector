import UIKit
import WebKit
import Capacitor
import AuthenticationServices
import os.signpost

/// The storyboard's root view controller. Registers the app's own plugins and turns on the edge swipe back.
class MainViewController: CAPBridgeViewController {
    private let nativeTabBar = NativeTabBarPlugin()
    override func capacitorDidLoad() {
        os_signpost(.event, log: ReadfoxLaunch.log, name: "BridgeReady")
        bridge?.registerPluginInstance(nativeTabBar)
        bridge?.registerPluginInstance(ReviewWidgetPlugin())
        bridge?.registerPluginInstance(NativeMediaControlsPlugin())
        bridge?.registerPluginInstance(NativeRefreshPlugin())
        bridge?.registerPluginInstance(NativeActionSheetPlugin())
        bridge?.registerPluginInstance(NativeAuthenticationPlugin())
        bridge?.registerPluginInstance(NativeCredentialPlugin())
    }

    override func webViewConfiguration(for instanceConfiguration: InstanceConfiguration) -> WKWebViewConfiguration {
        let configuration = super.webViewConfiguration(for: instanceConfiguration)
        let version = ProcessInfo.processInfo.operatingSystemVersion.majorVersion
        configuration.applicationNameForUserAgent =
            [configuration.applicationNameForUserAgent, "ReadfoxOS/\(version)"]
                .compactMap { $0 }
                .joined(separator: " ")
        return configuration
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        nativeTabBar.updateForWindowSize()
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        webView?.allowsBackForwardNavigationGestures = true
        let dynamicBg = UIColor { traits in
            traits.userInterfaceStyle == .dark
                ? UIColor(red: 0x17 / 255.0, green: 0x14 / 255.0, blue: 0x0f / 255.0, alpha: 1)
                : UIColor(red: 0xf3 / 255.0, green: 0xee / 255.0, blue: 0xe3 / 255.0, alpha: 1)
        }
        view.backgroundColor = dynamicBg
        webView?.isOpaque = false
        webView?.backgroundColor = dynamicBg
        webView?.scrollView.backgroundColor = dynamicBg
    }
}

@objc(NativeAuthenticationPlugin)
final class NativeAuthenticationPlugin: CAPPlugin, CAPBridgedPlugin, ASWebAuthenticationPresentationContextProviding {
    let identifier = "NativeAuthenticationPlugin"
    let jsName = "NativeAuthentication"
    let pluginMethods: [CAPPluginMethod] = [CAPPluginMethod(name: "open", returnType: CAPPluginReturnPromise)]
    private var authentication: ASWebAuthenticationSession?

    @objc func open(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard self.authentication == nil,
                  let raw = call.getString("url"), let url = URL(string: raw),
                  let current = self.bridge?.webView?.url,
                  url.scheme == "https", current.scheme == url.scheme,
                  let host = url.host, ["readfox.app", "test.readfox.app"].contains(host),
                  current.host == host, url.port == nil, current.port == nil,
                  url.user == nil, url.password == nil, url.path == "/app-auth",
                  self.bridge?.viewController?.view.window != nil
            else {
                call.reject("Invalid authentication request")
                return
            }
            let session = ASWebAuthenticationSession(url: url, callbackURLScheme: "readfox") { callback, error in
                DispatchQueue.main.async {
                    self.authentication = nil
                    if (error as? ASWebAuthenticationSessionError)?.code == .canceledLogin {
                        call.resolve()
                        return
                    }
                    guard let callback,
                          callback.scheme == "readfox", callback.host == "auth-complete",
                          let code = URLComponents(url: callback, resolvingAgainstBaseURL: false)?
                              .queryItems?.first(where: { $0.name == "code" })?.value,
                          code.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil
                    else {
                        call.reject("Authentication did not complete")
                        return
                    }
                    call.resolve(["code": code])
                }
            }
            session.presentationContextProvider = self
            self.authentication = session
            if !session.start() {
                self.authentication = nil
                call.reject("Could not open authentication")
            }
        }
    }

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        bridge?.viewController?.view.window ?? ASPresentationAnchor()
    }
}
