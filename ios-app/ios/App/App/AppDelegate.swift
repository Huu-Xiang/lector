import UIKit
import Capacitor
import os.signpost

enum ReadfoxLaunch {
    static var initialURL: String?
    static var acceptsInitialURL = true
    static let log = OSLog(subsystem: "app.readfox.ios", category: "Launch")
}

@main
class AppDelegate: UIResponder, UIApplicationDelegate {

    var window: UIWindow?

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        ReadfoxLaunch.initialURL = (launchOptions?[.url] as? URL)?.absoluteString
        os_signpost(.event, log: ReadfoxLaunch.log, name: "AppDidLaunch")
        return true
    }

    func application(_ app: UIApplication, open url: URL, options: [UIApplication.OpenURLOptionsKey: Any] = [:]) -> Bool {
        if ReadfoxLaunch.acceptsInitialURL { ReadfoxLaunch.initialURL = url.absoluteString }
        return ApplicationDelegateProxy.shared.application(app, open: url, options: options)
    }

    func application(_ application: UIApplication, continue userActivity: NSUserActivity, restorationHandler: @escaping ([UIUserActivityRestoring]?) -> Void) -> Bool {
        if ReadfoxLaunch.acceptsInitialURL { ReadfoxLaunch.initialURL = userActivity.webpageURL?.absoluteString }
        return ApplicationDelegateProxy.shared.application(application, continue: userActivity, restorationHandler: restorationHandler)
    }

}
