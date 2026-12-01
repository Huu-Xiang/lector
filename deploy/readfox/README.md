# Readfox deployment (no secrets)

Files that live in `/srv/lector` on the server. Secrets are NOT stored here:

- `.env` (app secrets, written on the server) and `.env.backup` (R2 keys) are created by
  `set-secrets.sh` / by hand and are backed up, age-encrypted, by `backup.sh`.
- `age-recipient.txt` holds only the PUBLIC age key; the private key stays offline.

`Caddyfile` here holds only the `readfox.app` site. The server copy also has a
global options block and site blocks for the operator's other services; keep
those when you copy this file to the server. `deploy.sh` does not copy either file.

Caddy writes access logs to `/srv/lector/logs/readfox.json` (rolled at 20 MiB,
kept 30 days). Client IPs are cut to /24 (IPv4) or /48 (IPv6). Cookie and
Authorization headers and `token` query values are dropped.

Update: run `./deploy.sh <commit-sha>` in `/srv/lector`. The script sets
`LECTOR_VERSION`, pulls the image, and restarts Lector. It then removes old
Lector images. It keeps the new image and the previous image for rollback.

## LLM connection warm-up and latency probe

Bun's `fetch` keeps connections open, so the model API needs no extra keep-alive
setting. A test checks reuse on a plain-HTTP local server, not TLS
(`api/src/lib/llm/openai-compatible.test.ts`). An idle connection still closes
after a while, and the next call pays a new TLS handshake.

- `LLM_PREWARM=1` in `/srv/lector/.env` makes the API send `GET $OPENAI_COMPAT_URL/v1/models`
  at start and every 4 minutes. The request has no prompt and costs no tokens. Default: off.
- To compare the two DashScope endpoints, run this on the server. It sends 5 tiny
  chat requests to each endpoint and prints p50 and p95. It does not print the key.

      docker compose exec lector bun run src/scripts/llm-latency-probe.ts 5

  To switch endpoint, set `OPENAI_COMPAT_URL` in `.env` (no `/v1` suffix) and restart.

## Warm the English to Chinese cache

The step-by-step runbook is [warm-cache-en-zh.md](warm-cache-en-zh.md). It calls the paid model, so get the owner's approval first.

## Lesson prefetch

When a learner opens a lesson, the reader asks `POST /api/translate/prefetch` for the meanings of up to 12 words above the learner's level. It reads the shared cache first. It starts at most 4 new AI translations per lesson and 40 per user per day. It never uses the monthly allowance or the learner's own key. Set `LOOKUP_PREFETCH=0` in `/srv/lector/.env` to turn it off.

## Readfox Beta sign-in

The issuer and consumer run in cloud mode with separate databases, host-only cookies, and separate Better Auth session secrets. To enable the primary issuer, set:

- `READFOX_BETA_ISSUER_LOGIN_ORIGIN=https://readfox.app`
- `READFOX_BETA_ORIGIN=https://test.readfox.app`
- `READFOX_BETA_CLIENT_SECRET` to a new random secret of at least 32 characters.

Set `READFOX_BETA_NOTICE=1` in the Beta container to display the localized site-wide notice and official Readfox link.

On the main site, set `YOUTUBE_IMPORT_PENDING=1` for the app service to show YouTube subtitle import as Coming soon. The Beta site also shows this state.

On Beta, set `READFOX_BETA_CONSUMER=1`, `OIDC_ISSUER=https://readfox.app`, `OIDC_CLIENT_ID=readfox-beta`, `OIDC_CLIENT_SECRET` to the same OAuth client secret, and `OIDC_PROVIDER_NAME=Readfox`. The primary issuer registers one exact callback on startup. An existing Beta account with the same email needs explicit account linking before it can sign in this way.

Test locally with `npm run build && npx playwright test -c playwright.beta-sso.config.ts`. The harness creates two temporary databases. The primary site's authorization remains off until its issuer environment is configured.

## Native device sessions (M1)

Set `READFOX_NATIVE_AUTH=1` to enable the `device-v1` handoff and rotating refresh endpoints in cloud mode. Cookie sign-in remains available to the hosted app and old iOS shells. Set `NATIVE_MEDIA_ENABLED=1` and a separate random `NATIVE_MEDIA_SIGNING_KEY` of at least 32 characters to enable native audio. The media key must differ from `BETTER_AUTH_SECRET`. Keep all three settings on the API process. No native credential works in selfhost mode.

The native bundle must set `IOS_LOCAL_BUNDLE=1` and `API_URL=https://readfox.app` (an origin without `/api`). Its compiled `ReadfoxNativeIssuer` in `Info.plist` must match. These settings do not switch the launcher or enable a static export. The `NativeCredentials` bridge is available only at `capacitor://localhost`; it keeps refresh credentials in device-only Keychain storage. The existing remote authentication plugin remains separate. Plugin registration and the XCTest target can be regenerated with `ios-app/scripts/add-native-ui.rb` and `ios-app/scripts/add-native-auth-tests.rb`.

Access credentials expire after five minutes. A refresh rotates once and never extends the family past 30 days or its parent browser session. Reuse revokes the family. Deleting the parent session, resetting a password, or suspending/deleting the account invalidates device access. An uncertain refresh delivery or failed Keychain write requires sign-in again. Offline logout clears the local credentials immediately; an abandoned access credential can remain valid until its five-minute expiry.

Audio tickets last 60 seconds and authorize GET/HEAD for one account, family, lesson and language. For key rotation, put the old value in `NATIVE_MEDIA_PREVIOUS_SIGNING_KEY`, set `NATIVE_MEDIA_PREVIOUS_KEY_UNTIL` to a fixed Unix timestamp in milliseconds at most 60 seconds ahead, replace `NATIVE_MEDIA_SIGNING_KEY`, then restart the API. Only the new key signs tickets. The previous key verifies tickets only until that fixed deadline. Remove both previous-key settings after the overlap; startup refuses an invalid overlap configuration and ignores an expired previous key. Merge the `X-Real-IP` overwrite and query/header redaction additions in the repo Caddyfile into the server file before enabling native media. Never log ticket queries, callback queries, proof headers or refresh bodies.

To stop new native sign-ins, unset `READFOX_NATIVE_AUTH`. To invalidate existing devices as well, run `UPDATE native_families SET revokedAt = COALESCE(revokedAt, unixepoch() * 1000)` against a backed-up database. Leave the additive native tables in place. Do not copy native rows with the local-data adoption tool.

M1 still needs a device run for the WKWebView Origin, email/Google/MFA return, audio seeking and lock-screen playback. Apple Sign In is a separate provider integration; resolve the store login-services requirement before external release.
