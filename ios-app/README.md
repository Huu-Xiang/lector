# Readfox iPhone app

The default shell uses the local static interface at `capacitor://localhost`. Its API origin is `https://readfox.app`. The legacy remote shell remains an explicit build option.

## Beta App Review fields

| Field                  | Value                                                                                                                     |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Privacy policy address | `https://readfox.app/privacy`                                                                                             |
| Feedback contact       | `https://readfox.app/feedback`                                                                                            |
| Demo account           | A Free plan account with no personal data. Create it on the website and verify its email.                                 |
| Demo password          | Enter it only in the App Store Connect review fields. Never write it in this repository. Change it after Beta App Review. |

Notes for the reviewer:

- The app shows no price and no purchase, upgrade, or redeem-code screen.
- Before the first request that sends text to an AI service, the app asks for consent once.
- Account deletion is in Settings, under Delete account.

## Build the shell

Needs Xcode 26 or later (Apple's upload rule since April 2026), Node, and CocoaPods (`brew install cocoapods`). The shell uses Capacitor 7. Run CocoaPods with a UTF-8 locale (`LANG=en_US.UTF-8`); without it `pod install` stops with an encoding error.

```bash
npm run build:ios
cd ios-app
npm ci
npx cap sync ios
npx cap open ios
```

`npm run build:ios` creates an isolated Next project in `.build/`. It validates the export before replacing `www/`. A failed build keeps the previous bundle. The Web build stays standalone. Neither build writes to the other build's output.

The local export contains six interface locales, all library covers, licensed font subsets, English/Russian and French/Spanish vocabulary banks, and the first chapters of _A Little Princess_ and _Les Petites Filles modèles_. The two public samples are read-only and do not write to account queues. `web/starter-manifest.json` records their sources. `web/fonts/sources.json` records font inputs, embedded copyright notices, and selected code points. To regenerate fonts from a clean Web build, use Python with FontTools and Brotli: `python3 scripts/build-ios-fonts.py .next/static/media` from the repository root.

Collection and reader IDs use `/collection/view/?id=…` and `/read/view/?bookId=…`. Local links, router calls, prefetch, and native entries share the URL codec. Query state and word fragments survive navigation. Vocabulary language uses `/vocab-test/?language=en` (also `fr` and `es`). Public books, legal pages, and hosted account callbacks stay on HTTPS.

The first screen does not wait for the API. A native Keychain receipt can reveal only that account's saved lessons; it cannot authorize API calls or queue sync. The first local release can require sign-in again. Missing remote cookies do not erase `offline.json` v1. Explicit logout and account deletion still clear local data. Old origin-bound book caches stay separate and may need a new download.

Native `AppDidLaunch`, `BridgeReady`, `StartupHydrated`, and `UsableFrame` signposts support launch diagnostics. The local surface owns splash dismissal after its controls mount. The ten-second native splash auto-hide is a recovery bound, not normal dwell. The next-display-frame signal is diagnostic; OS launch-to-interactive needs a shared native/XCTest trace including time before `AppDidLaunch`. Run the plan's 30 process-cold samples per state on both simulator and physical iPhone. The <500 ms p95 and <=35,000,000-byte distribution IPA gates require those measurements and a signed archive; raw bundle bytes do not prove either gate.

For the old remote shell, run `LECTOR_IOS_LEGACY_SHELL=1 npx cap copy ios`. It copies `launcher/` and restores the explicit hosted navigation permission. Normal local builds do not run `launcher.js`, set `server.url`, or redirect to the website. `ReadfoxApp/1`, `ReadfoxOS/…`, native plugin registrations, share/widget entries, and service-worker exclusion remain in use.

Run `npx playwright test -c ios-app/playwright.static.config.ts` from the repository root after building. This checks the static HTTP harness. Capacitor MIME/RSC serving, native authentication, plugins, and launch timing still need simulator/device checks. Confirm the M1 server contract is deployed before distributing a local binary. Archive/upload and TestFlight distribution require owner approval.

## Offline reading

The web app keeps the five lessons you opened last in `offline.json` (the app's Data folder, through the Filesystem plugin). The local welcome lists cached lessons after native identity restore and opens `offline.html`: a plain reader where a tap saves a word. Saved words wait in the same file and are sent when the account is signed in and the phone is online. Explicit logout or account deletion clears the file. Reauthentication keeps it quarantined until the same account signs in. The file format is shared by `src/lib/offline/store.ts` and `launcher/logic.js`; `tests/launcher.test.ts` checks that they agree.

## Release setup (needs the paid Apple Developer account)

Your steps, in order. Nothing here is done by the code.

1. Enroll in the Apple Developer Program as an individual: <https://developer.apple.com/programs/enroll/>.
2. In App Store Connect, create the app record with bundle id `app.readfox.ios`. Check that the name "Readfox" is free.
3. Open Membership in the developer portal and copy the 10-character Team ID. Replace `TEAMID` in `public/.well-known/apple-app-site-association` with it and deploy the site. Check `https://readfox.app/.well-known/apple-app-site-association` answers with `application/json` and no redirect.
4. In Xcode, select the App target, open Signing & Capabilities, choose your team, and add two capabilities: Associated Domains (`applinks:readfox.app`) and Push Notifications. Select the App target and the ReviewWidget target in turn and check that App Groups lists `group.app.readfox.ios`; Xcode registers the group when the team is set.
5. In the developer portal, create an APNs key (Keys, then the Apple Push Notifications service box). Download the `.p8` file once and note the Key ID. Put `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_BUNDLE_ID=app.readfox.ios`, and `APNS_KEY` in the server `.env`. Never commit them.
6. Edit the server's Caddyfile to match `deploy/readfox/Caddyfile` (the `@anonHome` rule skips the landing page when the user agent contains `ReadfoxApp/`) and reload Caddy. `deploy.sh` does not ship this file.
7. Replace the app icon (1024 px) in `ios/App/App/Assets.xcassets/AppIcon.appiconset` and the launch screen.
8. Archive the app in Xcode, upload it, and add testers in TestFlight. External testers need Beta App Review: fill the fields in the table above.
9. After Beta App Review, change the demo account password.

## Device test script

Run these on a real iPhone from a TestFlight build.

- Start: the app opens to sign-in, signs in, and shows the library. A signed-out first launch lands on sign-in, not the landing page.
- Purchase surfaces: Settings shows no upgrade button, price, redeem box, or add-to-home-screen card. A paid plan still shows its name.
- Reminder: turn on the reminder in Settings for a time two minutes ahead, with at least one card due. One notification arrives, and tapping it opens practice. With no card due, none arrives.
- Offline: open a lesson, switch to airplane mode, close and reopen the app, read the lesson, and save a word. Go online and open the app: the word appears once in Vocab.
- Email link: sign up, then tap the verify link in Mail. The app opens and the email shows as verified.
- Share: in Safari, share an article to Readfox. The app opens on a new lesson.
- Selection: in the reader, hold a word and drag across a phrase. The page does not scroll and the phrase is selected.
- Tab bar: tap each tab; the page changes and the phone gives a light tap. Open a word in the reader, a dialog, and the keyboard: the tab bar steps aside each time.
- Swipe back: open a lesson and swipe from the left edge. The library comes back.
- Widget: add the Readfox widget to the home screen. It shows the cards due; after a review round it shows the new count. Tapping it opens practice. After sign-out it asks you to open the app.

## Share extension

`ios/App/ShareExtension/` is a Share Extension target that takes a web link from the share sheet and opens `readfox://share?url=…`. The app then loads `/share`, which extracts the article and makes a lesson. The target was added by `scripts/add-share-extension.rb`; the script does nothing when the target exists. The extension has its own bundle id (`app.readfox.ios.ShareExtension`), so it needs its own signing in Xcode. It needs no App Group.

## Native interface

The app draws some of its interface natively, on top of the web page.

- `MainViewController.swift` replaces Capacitor's root view controller (set in `Main.storyboard`). It registers the two plugins below and turns on the edge swipe back.
- `NativeTabBarPlugin.swift` is a UITabBar over the bottom of the web view on iPhone and in narrow iPad windows. On iPadOS 17 and earlier, the app keeps bottom tabs. Regular windows on iPadOS 18 use opaque top tabs. On iPadOS 26 and later, an updated shell places UIKit Liquid Glass in the top toolbar. The page keeps its top tabs available until the shell can show the native control. The shell adds its system major version to the web view user agent so desktop-mode iPad can choose the correct appearance. iPad defaults to Library, Statistics, Practice, and Me. The page sends the tabs and selection through `src/components/NativeBridge/NativeTabBarSync.tsx`. The bar hides in the reader, under a dialog or sheet, and while the keyboard is up. Built with the iOS 26 SDK, the bar takes the Liquid Glass look.
- `ReviewWidgetPlugin.swift` saves the review counts the page sends into the App Group, and `ReviewWidget/` is a WidgetKit extension that shows them (small, medium, and two lock screen sizes). The widget opens `readfox://practice`. It needs iOS 17; the app itself still runs on iOS 14.
- The web side marks the page with `data-native-app` before first paint (`src/app/layout.tsx`); `globals.css` then uses the system font at the iOS text size setting (Dynamic Type), flat buttons, tinted selected options, 44-point tap targets, and a short slide on page changes.
- Interface text uses the system font. iOS 17 uses semibold page titles, iOS 18 and later use bold titles, and iPadOS 26 and later use the system rounded font for the glass tabs. Book titles and reading text retain their reading typography.
- On iPhone, page headings, settings panels, and lists use less space. Touch targets still use at least 44 points in these layouts. The reader keeps its own text size.
- Settings opens one group at a time on iPhone. Tap the streak badge to choose a daily goal, then select the number of minutes or words. Tap Languages for interface and translation languages, or Appearance and navigation for the extra tab and theme.
- The tab bar has three tabs by default: Library, Statistics, and Me. Me opens Vocab, the vocabulary test, Practice, Journal, and Settings. Settings can add one extra tab for Practice or Journal on this device. The top bar has no background at rest and shows the small title and a blur once the page scrolls, like an iOS 26 scroll edge.

`scripts/add-native-ui.rb` added these files and the ReviewWidget target to the Xcode project; it does nothing when they are there. Run it with CocoaPods' Ruby, as for the share extension script.

To try web changes in the simulator, copy the built `App.app`, set `server.url` to `http://localhost:3456` (with `cleartext: true`) in its `capacitor.config.json`, sign it again with `codesign -f -s -` and an entitlements file that holds only the App Group, and install it with `xcrun simctl install`. The push and associated-domain entitlements need a provisioning profile: with them, an ad hoc signed build does not launch in the simulator. Never commit that setting.
