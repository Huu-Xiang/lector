# Readfox Chrome Clipper

中文：

1. 打开 `chrome://extensions`（Edge/Brave 使用对应扩展页），开启「开发者模式」。
2. 点击「加载已解压的扩展程序」，选择本目录。
3. 登录 Readfox，打开文章，点击扩展图标，选学习语言后保存。可切换全文或选中文字；仅私人学习使用。浏览器不允许跨站 Cookie 时，在设置中填入具有 `collections:write` 权限的个人令牌。

English:

1. Open `chrome://extensions` and enable Developer mode.
2. Click Load unpacked and select this directory.
3. Sign in to Readfox, open an article, click the extension, choose the learning language and save. Choose Full Article or Selected Text. Use only for personal study. If cookies are blocked, enter a personal token with `collections:write` scope in settings.

Custom server: open Server settings and enter its HTTPS origin (HTTP localhost is supported). Grant access when Chrome asks. Self-hosted servers must include the clip endpoint and extension CORS support.

Chrome Web Store: ZIP this directory's contents with `manifest.json` at the ZIP root. Upload through the Chrome Web Store developer dashboard, add screenshots and privacy disclosures, explain activeTab/scripting/storage and optional server permissions, then submit for review. No build step is required. Tokens stay in local extension storage; selected text or rendered page HTML is sent only to your chosen server on Save.
