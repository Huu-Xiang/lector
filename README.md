# Lector

Lector is a language-learning reader. It is an open-source alternative to
LingQ and Clozemaster. Use [Lector Cloud](https://app.lector.dev), or self-host
it with one Docker Compose file.

Import the text that you want to read. Tap a word for a translation. Save it.
Practise it. Send it to Anki. A self-host stores data in one SQLite file.

[Try the hosted app](https://app.lector.dev) · [Docs](https://lector.dev) · [Discord](https://discord.gg/XBEnx2ZWd5)

[![License](https://img.shields.io/badge/license-AGPL%20v3-blue?style=flat-square)](LICENSE)
[![Self-hosted](https://img.shields.io/badge/self--hosted-yes-orange?style=flat-square)](https://lector.dev)
[![Release](https://img.shields.io/github/v/release/heuwels/lector?style=flat-square)](https://github.com/heuwels/lector/releases)

![The Lector reader with colour-coded word states](https://lector.dev/images/reader.png)

On phones, Library shows a continue-reading card and a three-column cover grid.
Discover has daily reading in English, French, Chinese, and Spanish, plus a free book catalog.
Articles load 24 at a time. Translated summaries load for the articles on screen.
The catalog has English, French, Korean, Spanish, and Chinese books, with CEFR reading levels.
The homepage shows current free book counts by language and links to each catalog.
It includes English and French short science and travel collections.
Browse curated shelves for beginners, non-fiction, quick reads, and classics.
Filter books by length, or open Discover for short modern articles.
The iOS tabs are Library, Discover, Statistics, and Me. You can add Practice or Journal.

Statistics includes a weekly reading leaderboard, with an anonymous fox alias by
default. Set a display name in Settings → Account, or hide your ranking on the
Stats page. Share a PNG recap of your last seven days of reading. The week resets every Monday at 00:00 UTC.
Readers who pass the weekly threshold can receive an email recap. Eligible top
three readers receive a single-use Pro gift code.

The Readfox iOS app can bundle its interface, six display languages, book covers,
and two public first chapters for offline launch. Account data and AI still need
the Readfox API. See [iOS build instructions](ios-app/README.md).

Set a daily goal of 1–500 reading minutes or 1–999 reviewed words.
Use the slider or enter an exact number in the library or Settings.

A local dictionary covers common words with no API key.

Optional local models run through the bundled Ollama service.

Optional cloud models cover rare words and the tutor.

| App                                               | Host                              | Database    | Anki                 |
| ------------------------------------------------- | --------------------------------- | ----------- | -------------------- |
| **Lector**                                        | Lector Cloud, or one Compose file | SQLite      | Two-way (beta)       |
| [LingQ](https://lector.dev/vs/lingq/)             | Hosted only                       | Cloud       | File export          |
| [Clozemaster](https://lector.dev/vs/clozemaster/) | Hosted only                       | Cloud       | No documented export |
| [Lute](https://lector.dev/vs/lute/)               | pip, Docker, or source            | Local files | One-way AnkiConnect  |
| [LinguaCafe](https://lector.dev/vs/linguacafe/)   | Four Compose services             | MySQL       | One-way AnkiConnect  |

Full pages live at [lector.dev/vs](https://lector.dev/vs/).

## Quick start

You need Docker and Docker Compose.

```bash
git clone https://github.com/heuwels/lector.git
cd lector
docker compose up -d
```

Open [http://localhost:3400](http://localhost:3400).

The UI listens on port 3400. The API listens on port 3457. The browser calls the API directly, so both ports must be reachable.

If the browser is not on the server, set `API_URL` to the origin that the browser uses for the API. Example: `http://192.168.1.10:3457`.

```bash
# optional: cloud translation for rare words
export ANTHROPIC_API_KEY=sk-ant-...
docker compose up -d
```

The image is `registry.lector.dev/lector:latest`. That is our own address in
front of GitHub's registry, and pulling through it is the only way we have any
idea how many installs exist — GitHub publishes no pull statistics. No IP
address is stored; the [privacy policy](https://lector.dev/privacy/) explains
what is recorded and how. To stay out of those numbers, pull
`ghcr.io/heuwels/lector:latest` instead — it is the identical image, and both
Compose files carry it as a commented-out line.

A production Compose file with health checks lives in [`deploy/`](deploy/). Full
environment notes live in [`deploy/README.md`](deploy/README.md).

If you do not want to run a server, use the hosted app at [app.lector.dev](https://app.lector.dev). Paid plans start at $5 per month.

## Features

Scan book pages and papers from a camera or uploaded photos. Review and edit the
verbatim text before saving. Figures are cropped in the same OCR pass. Open the
original pages or zoom a figure from the reader. Cloud access requires Pro+ or
Max (50 or 150 attempted pages per UTC day); self-hosts and admins can also use it.
Each batch accepts up to 10 pages. Private photos have a 256 MB storage limit.
OCR uses the managed OpenAI-compatible endpoint (`OPENAI_COMPAT_URL` and
`OPENAI_COMPAT_API_KEY`). `LECTOR_OCR_MODEL` defaults to
`google/gemini-2.5-flash-lite`; select a vision model your endpoint supports.
The page image is sent to that provider once for both text and figure boxes.
Photos are stored under `DATA_DIR/photo-assets`; include this directory in backups.
Use this feature only for material you have the right to digitize.

- **Reader appearance.** Drag the floating Aa button to either edge. Set the font, size, weight, spacing, page width, alignment, and paper color while you read. Use the same settings for all languages, or set them for one language. Fonts are free and served by Readfox.
- **Reader.** Import a file or a stream. Each word has a state: new, learning, or known. Tap a word for a translation. Select Add to vocabulary or press S to save it. To save each word you look up, turn on auto-save in Settings. In the iOS app, tap More actions to set a word level. The reader accepts:

  - an EPUB file
  - a Markdown file
  - a web article (arXiv links try the full HTML paper, then fall back to the abstract)
  - pasted text
  - a YouTube transcript (coming soon on readfox.app and Readfox Beta)
  - a podcast

- **Library search.** Search your books by title, author, or text. Filter results by group and open a book or passage.
- **Cloze practice.** Frequency-ordered sentences. Choose an answer from a list, or type the missing word. Spaced repetition (SRS) with mastery levels.
- **Word review.** Each saved word becomes a review card. The card asks one of three questions: choose the meaning, a recognition card (Know, Fuzzy or Don't know), or a fill-in on the sentence you saved. An optional spelling goal also asks you to type the word. Fill-in cards show real example sentences with their source: a library book, Tatoeba, or an AI example. FSRS schedules the cards on the server. The card stage matches the word level in the reader.
- **Vocabulary.** Save words as you read. Track known and learning states. Save phrases as well as single words.
- **Readfox hosted plans.** The public storefront offers Free and Pro. Free includes 300 AI word fallbacks and 50 phrase translations and deep AI explanations per month. Pro includes unlimited word lookups subject to fair use, 1,000 phrase translations and deep AI explanations per month, unlimited collections and lessons, and the option to use your own AI key. Existing Pro+ and Max plans remain supported.
- **Native account access.** Local iOS builds can sign in through the system browser and keep device credentials in Keychain. Private images and lesson audio remain account-scoped. This support requires operator configuration. The default iOS build bundles the interface locally; older installed shells can still use the hosted interface.
- **Readfox Beta sign-in.** Use your existing Readfox account on a beta site configured by the operator. Each site keeps its own reading and study data.
- **Vocabulary test.** Free, public tests are available for English at `/vocab-test`, French, Spanish, Korean, and Chinese. The English test offers Russian answer choices and feedback for the Russian interface. Each test estimates your vocabulary size, gives a level from A1 to C2, and suggests free books you can read. A first result is available after eight questions. The first three words are of medium difficulty, then the test adapts. The English test uses the same pool of 6,000 words in both interface languages. The browser remembers which words it asked, so a retake uses new words. You can see the full result without an account. With a free Readfox account, you can save an English test result to your history and get a PDF by email. You can also set your reading level separately. Book picks follow that level. Share a result as a PNG card.
- **English books for Russian speakers.** Choose Русский at `/books/en` to browse Russian book titles and descriptions. Setup offers English as the first choice. Book picks follow your reading level, or start at A1 if you are not sure. The books stay in English.
- **Chrome Clipper.** Save rendered articles or selected text privately with the [Chrome, Edge and Brave extension](extensions/chrome-clipper/README.md). It supports Readfox and custom HTTPS servers.
- **Anki.** The [Lector Sync add-on](https://ankiweb.net/shared/info/1098736891) on AnkiWeb is the recommended integration. The add-on code is `1098736891`. Cloud mode and a remote HTTPS self-host always use it. A local self-host can instead push cards to AnkiConnect on the computer that runs Anki. Reviews in Anki can update mastery in Lector.
- **Tutor and journal.** Ask grammar questions in plain language. Write in the target language. The tutor returns corrections. Use the Claude API or a local model.
- **Listen.** Optional text-to-speech (TTS). ListenAlong uses server speech with female and male voices and a browser voice fallback. Generate audiobooks for imported books with female or male voices and play each chapter as it is ready. Download book audio for offline listening. Playback speed changes use the saved audio. An optional EU audio cache selects the faster route and warms up to five upcoming sentences, with automatic origin fallback. YouTube captions stay timestamped. A podcast upload can become a transcript and a listen-along lesson.
- **iPhone and iPad navigation.** iPad shows Library, Statistics, Practice, and Me by default. iPhone shows Library, Statistics, and Me by default. On iPadOS 18 and later, a wide window puts the tabs at the top. The iPadOS 26 app uses native Liquid Glass for these tabs. Wide iPad windows show book recommendations alongside the library. The library features a book at the top and can reopen the current chapter. The Me tab opens Vocabulary, the vocabulary test, Practice, Journal, and Settings. In Settings, choose Practice, Journal, or no extra tab for this device.
- **iPhone reading and vocabulary.** Resume an unfinished chapter from Continue Reading. The reader toolbar hides as you read and returns when you scroll up or tap empty space. Word lookup snaps between two sheet heights. Search vocabulary with status filters, swipe a word to mark it known or delete it, or select words for bulk actions. ListenAlong supports lock-screen playback controls where the device provides them. Statistics shows a word-count milestone before there is enough history for a growth curve.
- **Daily goal on iOS.** Tap the streak badge or open Settings to change your goal. Choose Reading for minutes or Review for words, then scroll to the amount and save.
- **iPhone forms and sheets.** Account setup, book details, the journal, and feedback use full-width controls. Imports, reading options, the book picker, and journal entry details open as bottom sheets. Active practice drills use one Back control and hide keyboard shortcut hints.
- **iOS system controls.** ListenAlong shares playback controls with the lock screen and headphones. Pull down to refresh the library, statistics, vocabulary, journal, Me, or book details. Tap the selected tab again to return to the top. A tab badge shows words ready for review. Deletes use the system confirmation sheet when the installed app supports it.
- **Offline books.** On a book page, select Download offline to keep every chapter and its images on this device. New free books, feed articles, and EPUB, URL or text imports download in the background when online, unless Data Saver is on. Downloads run one book at a time and continue as you move between pages. A thin bar at the bottom of each cover shows progress, then fades after completion. Select Remove cache to delete the download. Downloads are specific to your account and are removed when you sign out. Recent pages open from a saved copy while the app checks for updates. Cover preloading uses only your learning language and respects Data Saver.
- **Home screen app.** Lector is an installable web app. Settings shows the steps to add it to a phone's home screen. It then opens full screen from its icon.
- **Product analytics in Readfox cloud mode.** The operator can view source, sign-up, reading, review and payment totals in the admin dashboard. Public visits require a visible page and user interaction. Reports contain aggregate counts. Detailed analytics expire after 90 days, and summaries after 24 months. The service uses no third-party analytics tracker.
- **Data.** SQLite on your server. Export and restore from Settings. The self-host does not need a cloud account.

## Languages

The interface is available in English, Simplified Chinese, Traditional Chinese, Japanese, Korean, and Russian. Use the interface language picker to change it.

Language packs ship for:

- Afrikaans
- Bengali
- Czech
- Dutch
- Esperanto
- Finnish
- French
- German
- Greek
- Hindi
- Hungarian
- Indonesian
- Italian
- Japanese
- Koine Greek
- Korean
- Latin
- Mandarin Chinese
- Norwegian
- Polish
- Portuguese
- Russian
- Spanish
- Swedish
- Turkish
- Ukrainian

A pack includes a dictionary, frequency data, and cloze sentences. Japanese and Korean have a dictionary. They do not have a cloze bank yet. The reader still works for a language with no pack. Depth is lower without a pack. Korean also has free books.

The language picker lists only the languages that you study. Open the picker and select **Add a language** to start another one. Open Settings, then Languages, to add a language or to remove one from the list. A language that you remove keeps its words, texts, and cards.

The image holds no dictionaries. Lector downloads the dictionary for a language when you add that language. It keeps the file in the `lector-dict` volume, so an image update does not remove it. The download runs in the background. The language works at once, because a word with no dictionary entry yet goes to the AI lookup.

The `ghcr.io/heuwels/lector:full` tag holds every dictionary. It is about 2.6 GB larger. Use it for an air-gapped install. Set `DICT_FETCH=0` with it.

Afrikaans was the first pack. It remains the most complete reference set. It is not the product. The product is the reader for any language that you study.

See [lector.dev/docs/languages](https://lector.dev/docs/languages/) for pack status.

## Anki

Two transports exist. Open Settings, then Anki Integration, then Connection.

**AnkiConnect for a local self-host.** The browser talks to AnkiConnect on `localhost:8765`. Install the [AnkiConnect add-on](https://ankiweb.net/shared/info/2055492159). Allow your app origin:

```json
{
  "webCorsOriginList": ["http://localhost:3400", "http://localhost:3456"]
}
```

**Lector Sync add-on for cloud mode or a remote HTTPS self-host.** A page on HTTPS cannot call `localhost` on the computer that runs Anki. The add-on runs inside Anki Desktop. It pulls queued cards onto `Lector` note types. It writes review states back to Lector. Point `api_url` at your Lector origin.

## Configuration

If you want a file, copy `.env.example` to `.env`. Compose also reads the process environment.

| Variable            | Purpose                                                                                                           |
| ------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `ANTHROPIC_API_KEY` | Cloud translation and tutor. Optional. The local dictionary covers common words.                                  |
| `API_URL`           | Browser-facing API origin. Required when the browser is not on the server.                                        |
| `LECTOR_MODE`       | `selfhost` (default, one user, no login) or `cloud` (accounts).                                                   |
| `LLM_PROVIDER`      | `anthropic` (default) or an OpenAI-compatible backend.                                                            |
| `OPENAI_COMPAT_URL` | Local model endpoint. The bundled Ollama service is `http://ollama:11434`.                                        |
| `CLASSIFY_WORKER`   | Set to `1` to fill the fluency radar. Compose sets this for you.                                                  |
| `DICT_LANGS`        | Dictionaries to download at start. Use `all` for every language. Unset downloads only what you add in the picker. |
| `DICT_FETCH`        | Set to `0` to never download a dictionary. Use it with the `:full` image.                                         |
| `DICT_DIR`          | Where the dictionaries live. The default is the `lector-dict` volume.                                             |
| `TRANSCRIBE_WORKER` | Set to `1` to transcribe podcast uploads. Needs a Whisper endpoint. See [`deploy/README.md`](deploy/README.md).   |

The app runs with no API keys. Claude is only required for rare words, phrase translation, and the tutor.

Set `TTS_EU_EDGE_URL` and `TTS_EDGE_SECRET` on the API to enable EU audio routing. The edge must share the secret and support the signed token and origin protocols.

The app caches TTS audio under `DATA_DIR/tts-cache`. Classification can use a provider batch API at half the synchronous price. Details live in [`deploy/README.md`](deploy/README.md).

### Cloud mode

`LECTOR_MODE=cloud` enables accounts. The self-host stays free. Cloud mode is also the multi-user option on your server.

Required:

- `BETTER_AUTH_SECRET`: generate with `openssl rand -base64 32`. Cloud mode does not start without it.
- `BETTER_AUTH_URL`: public origin for auth links, for example `https://app.example.com`.

Optional:

- `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET`: Sign in with GitHub.
- To sign in with an identity provider, set the OpenID Connect (OIDC) values `OIDC_ISSUER`, `OIDC_CLIENT_ID`, and `OIDC_CLIENT_SECRET`. `OIDC_PROVIDER_NAME` sets the button label, for example `Google`. The redirect URI is `<BETTER_AUTH_URL>/api/auth/oauth2/callback/oidc`.
- With `OIDC_ISSUER=https://accounts.google.com`, a Google login joins the account that has the same email address, when Google confirms the address. No other issuer joins accounts by email.
- `RESEND_API_KEY`: verification mail. Without it, mail lands in the server log.
- `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY`: bot protection on sign-up.

**CAUTION:** Do not change `LECTOR_MODE` before you read [Move self-host data to an account](#move-self-host-data-to-an-account). If you switch an existing self-host database to cloud mode, the old library stays in the database. The new account does not see it until you move it.

`LECTOR_CLOUD_GATE=external` sends login to a gateway such as Cloudflare Access. The AWS path lives in [`deploy/cloud/`](deploy/cloud/).

### Move self-host data to an account

In self-host mode every row belongs to the implicit `local` user. Cloud mode shows only rows that the signed-in account owns. An empty library after the switch is not data loss.

`adopt-local-data` moves every row from `local` to one fresh account. If the target account already owns rows, the script refuses. The default run does not write data.

1. Stop the app.
2. Copy `DATA_DIR` to a backup. Include `lector.db`. See [Backups](#backups).
3. Set `LECTOR_MODE=cloud`.
4. Set the auth variables.
5. Start the app.
6. Create the target account in the browser.
7. Check the mail link.
8. List accounts:

   ```bash
   docker compose exec lector sh -c \
     'cd /app/api && DATA_DIR=/app/data bun run src/scripts/adopt-local-data.ts --list'
   ```

9. Run the move with no write. The command prints per-table counts:

   ```bash
   docker compose exec lector sh -c \
     'cd /app/api && DATA_DIR=/app/data bun run src/scripts/adopt-local-data.ts --to you@example.com'
   ```

10. Run the same command with `--commit` to apply it.
11. Sign in.
12. Confirm the library, the vocabulary, and the stats.
13. Keep the backup.

To roll back:

1. Stop the app.
2. Restore `DATA_DIR`.
3. Unset `LECTOR_MODE`.

## Backups

- **In-app export.** Open Settings, then Learning data, then Export all learning data. This is a JSON export of the library, vocabulary, SRS state, journal, and stats. Restore it with the matching import.
- **Volume copy.** If the app is stopped, copy `DATA_DIR`. If the app still runs, create a SQLite checkpoint first:

  ```bash
  sqlite3 "$DATA_DIR/lector.db" "PRAGMA wal_checkpoint(TRUNCATE)" && cp -a "$DATA_DIR" /path/to/backups/
  ```

The hosted app streams writes to object storage with Litestream. See [`deploy/cloud/`](deploy/cloud/).

## Development

To run from source, read [CONTRIBUTING.md](CONTRIBUTING.md). That file also holds the folder styleguide and the OpenAPI rules.

```bash
npm install
npm run dev:api   # Hono API on :3457
npm run dev       # Next.js UI on :3456
```

Open [http://localhost:3456](http://localhost:3456).

## Data attribution

- **Sentence banks.** [Tatoeba](https://tatoeba.org), [CC BY 2.0 FR](https://creativecommons.org/licenses/by/2.0/fr/).
- **Dictionaries and frequency lists.** Wiktionary extracts through [kaikki.org](https://kaikki.org), Wikipedia dumps, and OpenSubtitles, plus pack-specific sources listed on [lector.dev](https://lector.dev/reference-data/).
- **English dictionary (Readfox fork).** [ECDICT](https://github.com/skywind3000/ECDICT) (MIT) and example sentences from [Tatoeba](https://tatoeba.org) (CC BY 2.0 FR). `scripts/build-dictionary-en.py` builds it.

## License

Copyright © 2026 Luke Boyle.

Licensed under the **GNU Affero General Public License v3.0** (AGPLv3). See [LICENSE](LICENSE). You may use, self-host, study, modify, and redistribute Lector. If you run a modified version as a network service, you must offer the matching source to its users. See AGPL section 13.
