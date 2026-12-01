# Settings domain

The native tab bar distinguishes selection from reselecting the current tab. Reselecting scrolls to the top, with Reduce Motion respected. Review counts badge Practice when that tab is present, otherwise Me; zero clears the badge. iOS 26 keeps its default UITabBarAppearance.

Me retains one semantic page header. Native phone Feedback uses the large-title page shell, touch-specific placeholder, full-width Send action, and chevron WeChat disclosure.

On iOS, the welcome screen links to sign-in and registration. Google sign-in uses the system authentication sheet. The sheet transfers the signed-in session back to Readfox with a short-lived, single-use code.

On iPhone, the default tabs are Library, Discover, Statistics, and Me. iPad adds Practice by default. Me opens Vocabulary, the vocabulary test, Practice, Journal, and Settings. In Appearance and navigation, Tab bar lets people choose Practice, Journal, or no extra tab on this device. The app settings page opens one group at a time. It uses dividers and smaller help text inside each group. The Languages group labels the app language, definition language, and languages you study. Links such as `/settings#anki-integration` open the relevant group.

This domain holds user keys, the LLM provider, personal access tokens, and account delete. Plan tiles live in [Billing](billing.md). Known-word import lives in [Vocabulary](vocabulary.md).

## Save settings

**App domain:** Settings

The settings page writes one key at a time.

| Role | Path | Function |
| --- | --- | --- |
| Page | `src/app/settings/page.tsx` | Settings page |
| Client | `src/lib/data-layer.ts` | `getSetting`, `setSetting`, `deleteSetting` |
| API | `api/src/routes/settings.ts` | `GET /:key`, `PUT /:key`, `DELETE /:key` |
| Keys | `api/src/lib/settings-keys.ts` | `validateSettingWrite` |

The `settings` table stores JSON values. Secret keys return a redaction sentinel on read.

The Account section starts with `ProfileNameSettings`. `GET /api/profile` reads the signed-in account's email and public nickname; `PATCH /api/profile` saves a nickname and/or leaderboard visibility. A non-empty nickname also updates Better Auth's user name. Clearing it restores the anonymous leaderboard alias and preserves the account name. `src/lib/leaderboard.ts` refreshes the subscribed web or native session after a name save; the native refresh waits for older profile reads and respects logout.

### Branches

- Theme and timezone write the same table.
- Practice settings write cloze and dictation keys.
- TTS settings write voice keys. See [Listen](listen.md).
- Anki settings write the AnkiConnect URL. See [Anki](anki.md).

## Configure LLM

**App domain:** Settings

Selfhost uses `LLMSettings`. Cloud uses `BYOKSettings`. `getProvider` reads the same keys on the API.

```mermaid
flowchart TD
  Mode{lectorMode} -->|selfhost| LLM[LLMSettings]
  Mode -->|cloud| BYOK[BYOKSettings]
  LLM --> Settings[PUT /api/settings/:key]
  BYOK --> Creds[PUT /api/byok]
  Settings --> Provider[getProvider]
  Creds --> Provider
```

| Role | Path | Function |
| --- | --- | --- |
| Selfhost UI | `src/app/settings/components/LLMSettings/index.tsx` | LLMSettings |
| Cloud UI | `src/app/settings/components/BYOKSettings.tsx` | BYOKSettings |
| Status | `api/src/routes/llm-status.ts` | `GET /` |
| BYOK API | `api/src/routes/byok.ts` | `GET /`, `PUT /`, `DELETE /` |
| Crypto | `api/src/lib/byok.ts` | `saveByokCredential`, `getByokCredential` |
| Provider | `api/src/lib/llm/index.ts` | `getProvider` |

### Branches

- Selfhost stores the endpoint in `settings`. It also stores the model and the key.
- Cloud stores the user key in `user_provider_credentials`. The server encrypts the secret.
- A valid BYOK key raises AI abuse caps. Product caps stay on the plan.
- OpenAI-compatible presets only fill the URL. The API sees one provider.

## API tokens

**App domain:** Settings

A personal access token lets a CLI or script call the API.

| Role | Path | Function |
| --- | --- | --- |
| UI | `src/app/settings/components/APITokens/index.tsx` | APITokens |
| Client | `src/lib/data-layer.ts` | `createApiToken`, `getApiTokens`, `revokeApiToken` |
| API | `api/src/routes/tokens.ts` | `POST /`, `GET /`, `DELETE /:id` |

The raw token shows once. The table stores a hash. Scope `*` is the default.

## Delete account

**App domain:** Settings

Cloud only. The user types `DELETE`. Better Auth sends a confirm email. The click erases the tenant data. Erasure keeps the product-mail opt-out row. That row stores a hash of the address.

| Role | Path | Function |
| --- | --- | --- |
| UI | `src/app/settings/components/DeleteAccount/index.tsx` | `handleDelete` |
| Client | `src/lib/auth-client.ts` | `authClient.deleteUser` |
| Engine | `api/src/lib/accounts.ts` | delete-user confirmation mail |

Selfhost has one implicit user. The card does not render.

### Tables

`settings`, `user_provider_credentials`, `api_tokens`.

Native iPhone Settings uses inset groups and 44px controls; reading-level headings and descriptions retain 15px and 13px sizes.
