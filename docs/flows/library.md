# Library domain

ReaderArticle and the reading font utility use the shared prose stack: Literata, hosted CJK faces, then platform fallbacks. CJK faces are ordered by the interface locale.

Native pull to refresh invalidates active account query scopes on the library and collection details. Reader, practice, setup, and other bare routes disable the refresh control. The library spaces recommendations below book captions. Collection and lesson deletes use a native action sheet when available, with browser confirmation as fallback.

Native phone collection details use a cover hero and numbered chapter rows; Add lesson sits outside the chapter group. Import options and the free-book picker use the shared bottom-sheet dialog presentation. Desktop and iPad keep centered dialogs and inline Import menus.

The free-book picker keeps its title and tabs at their full height while the list scrolls. Unread collection heroes omit the progress pill until rounded progress is above zero.

On phones, Library has a compact language/search/import toolbar, one continue-reading card, and a three-column cover grid across groups. An empty Library links to `/discover`. Desktop Library keeps group management, recommendations, and the free-book dialog. Library search matches book titles and authors as well as passages, with an optional group filter.

`/discover` uses `DiscoverContent` for a shared Books / Daily reading switcher, search, level and category/topic filters. Books use a compact two-column cover grid; articles use warm cards. Each item opens accessible details with its source and an add action. The All topic merges news, travel and science by article id, newest first; partial failures remain visible. English, French, Chinese and Spanish offer articles. Empty topics have no filter button. Articles show 24 at a time; Load more adds 24, and language, level, topic or search changes reset the page. Only rendered article IDs request translated summaries, and leaving a slice stops its queued batches. News retains 60 articles per language; travel and science retain 300 each. The built-in catalog includes 200 English, 150 French and 60 Spanish books, plus the other language packs. The English and French catalogs include curated short readers from evergreen feed exports. Reviewed Gutenberg expansion selections live in `scripts/library-expansion-{en,fr,es}.json`; `scripts/expand-gutenberg-library.py` builds them without replacing existing packs and checks source/title duplicates, lesson quality and emitted body word counts. Native pull to refresh reloads the catalog and active feed. The Library dialog still uses `FreeBooksContent`.

Private collection pages offer an audiobook panel. The panel polls active jobs, refreshes ready chapters, and plays available chapter audio with the native media capability when needed. Catalog books do not show the panel. Import dialogs use `ProAudiobookPerkStrip`; the file picker uses the import menu callout. The pricing card highlights the paid fast lane.

This domain holds collections, groups, lessons, and import. Word colour in the reader comes from the Vocabulary domain. A tap of a word is the Translation domain.

The library header holds Import, Free books, and New group. The collapsible recommendations list shows titles, authors or sources, and reading levels. Select a row to add the item and open its first lesson. When the library is empty, a short notice appears below the recommendations, with a starter pack action if one is available.

## Remembered pages

**App domain:** Library

Tab pages (library, discover, practice, journal, vocab, stats) and the 5 most recently read lessons draw the last content they had at once, then refresh in the background.

| Role | Path | Function |
| --- | --- | --- |
| Cache | `src/lib/query-cache.ts` | `cachedQuery`, `peekQuery`, `invalidateQueries`, `markQueriesStale`, `patchQuery` |
| Storage | `src/lib/query-cache-store.ts` | `readRecord`, `writeRecord`, `keepNewestRecords` |
| Getters | `src/lib/data-layer.ts` | `get*` with `PERSIST`, one `peek*` per getter |
| Refresh | `src/lib/use-query-refresh.ts` | `useQueryRefresh` |
| Preload | `src/lib/tab-preload.ts` | `preloadTabs`, mounted by SetupGuard |
| Scroll | `src/lib/tab-scroll.ts` | `useTabScroll` |

- Snapshots live in IndexedDB (`readfox-offline`, version 2, `snapshots`), with a small localStorage mirror under `lector-qc:` for synchronous rendering. Keys include user, language and resource. They expire after 14 days. AuthGuard hydrates the active user before opening the app. The `state` store and `offline.json` keep the version 1 launcher format.
- An edit (create, delete, rename) calls `invalidateQueries`: the records go, and the next read waits for the server.
- A save made while reading (progress, a saved word, a lookup count) calls `markQueriesStale`: the records stay, and the next read shows them, then refreshes. `updateLessonProgress` also writes the new position into the remembered lesson.
- A refreshed value that differs fires `lector-query-updated`. Pages listen with `useQueryRefresh`.
- Review sessions and cloze rounds always load fresh cards.
- Sign-out and a signed-out login page call `forgetLocalData` (`src/lib/sign-out.ts`). A switch of account drops the other user's records.

The entire For you header toggles the recommendations. On iPhone, the free-book picker shows compact rows. Tap a book title to expand its details. The collection page puts lesson actions, including reordering, in each row menu. Author and lesson counts use smaller text under the collection title.

## Prefetch and offline books

Shell idle work prefetches active native tab routes and the current continue-reading chapter. Library cards, Continue Reading and chapter rows warm data on pointer down or touch start. Reader text can render before word-state requests finish; idle work then prefetches N+1 with shared request deduplication and cancellation on navigation.

Collection pages offer Download offline, chapter progress and Remove cache. `src/lib/offline/download-queue.ts` owns the reactive user/language/book state and runs one book at a time across client navigation. Successful free-book claims, feed additions and EPUB/URL/text imports enqueue from the data layer; offline connections and Data Saver skip automatic downloads. Shelf covers and Continue Reading share a 2.5px bottom-edge progress bar with the detail control. Completion holds for one second, then fades and collapses over 300ms; Reduce Motion disables the animation. Identity changes abort active work, reject queued jobs and clear finish timers. `src/lib/offline/books.ts` stores a complete user/language/book manifest in IndexedDB and image responses in a per-book Cache Storage cache. Partial downloads are discarded. Downloaded text also goes into unchanged version 1 `offline.json` for the native launcher, beyond the five recent chapters. Offline image components resolve only the signed-in user's assets to temporary blob URLs. Sign-out and account switches purge other users' snapshots, manifests, images and launcher text, fencing late requests.

The iOS launcher trusts `Network.getStatus()`: online opens the site directly, offline opens the v1 cached library or retry screen. An unavailable network plugin falls back to the health check.

`LibraryWarmer` warms only the active language's public covers at concurrency two; Data Saver skips this work. The service worker caches `/library-covers/` with static assets and deletes only obsolete caches it owns.

## Load library item

**App domain:** Library

The user opens the library, opens a collection, then opens a lesson. The reader paints each word with a state from the known-word map.

### Path

```mermaid
sequenceDiagram
  actor User
  participant Home as Home page
  participant Coll as Collection page
  participant Read as ReadPage
  participant Reader as MarkdownReader
  participant DL as data-layer
  participant API as Hono API
  participant DB as SQLite

  User->>Home: Open /
  Home->>DL: getAllCollections
  Home->>DL: getAllGroups
  DL->>API: GET /api/collections
  DL->>API: GET /api/groups
  API->>DB: collections, collection_groups, lessons
  API-->>Home: Collection list

  User->>Coll: Click collection
  Coll->>DL: getCollection
  Coll->>DL: getLessonsForCollection
  DL->>API: GET /api/collections/:id
  DL->>API: GET /api/collections/:id/lessons

  User->>Read: Click lesson /read/:id
  Read->>DL: getLesson
  Read->>DL: getKnownWordsMap
  DL->>API: GET /api/lessons/:id
  DL->>API: GET /api/known-words
  Read->>Reader: lesson plus known-word map
  Reader->>Reader: tokenize then WordCell state
```

### Key files

| Role | Path | Function |
| --- | --- | --- |
| Library page | `src/app/(index)/page.tsx` | `loadData` |
| Collection page | `src/app/collection/[id]/page.tsx` | `load` |
| Reader page | `src/app/read/[bookId]/page.tsx` | `loadLesson` |
| Reader shell | `src/components/MarkdownReader/index.tsx` | `makeWordSegmentation` |
| Markdown blocks | `src/components/MarkdownReader/ReaderArticle.tsx` | `ReaderBlock` |
| Word colour | `src/components/WordCell/index.tsx` | `onActivate` |
| Client | `src/lib/data-layer.ts` | `getAllCollections`, `getCollection`, `getLessonsForCollection`, `getLesson`, `getKnownWordsMap` |
| API | `api/src/routes/collections.ts` | `GET /`, `GET /:id`, `GET /:id/lessons` |
| API | `api/src/routes/lessons.ts` | `GET /:id` |
| API | `api/src/routes/known-words.ts` | `GET /` |
| Tokenize | `languages/tokenizer/index.ts` | `tokenize` |

### Branches

- The iPad library features a book with reading progress first and places recommendations alongside books when there is room. Regular windows on iPadOS 18 and later use top tabs. On iPadOS 26 and later, the shell draws the tabs in UIKit Liquid Glass when the layout has enough room. Narrow iPad windows, iPadOS 17 and earlier, and iPhone use bottom tabs. iPad defaults to Library, Discover, Statistics, Practice, and Me in either position. Settings can replace Practice with Journal or remove the extra tab. The reader provides its own Back button.

- A collection that holds one lesson links from the library to `/read/:id` (`onlyLessonId` in the collection list). The card's details link opens its page, and Back in the reader returns to the library.
- A free-book section with a generated title that reuses a book label shows its opening words in the collection and its section number in the reader. Original source headings stay visible.
- A collection without `coverUrl` gets a drawn cover (`src/components/CollectionCover`).
- If `transcriptionStatus` is `pending` or `processing`, the page polls `getLesson` every 4 seconds.
- If `transcriptionStatus` is `error`, the user can retry with `POST /api/lessons/:id/retry-transcription`.
- If `sourceType` is `youtube`, the reader uses `YouTubePlayer` and `TranscriptReader`.
- If listen mode is on and audio segments exist, the reader uses `ListenAlong`.
- Else the reader uses `ReaderArticle`.
- The pack is the lesson language, not the UI language.
- A lesson in CJK stores tokens in `lessons.segmentWords`. The reader uses longest match. If that fails, it uses `Intl.Segmenter`.
- Spaced languages use the regex tokenizer. `segmentWords` is null.
- If the collection does not exist, the app sends the user back to `/`.
- If the lesson id is for another language, `resolveLanguage` returns 404.

### Tables

`collections`, `collection_groups`, `lessons`, `knownWords`. Audio lessons also use `transcript_segments`.

### Tests

`e2e/collections.spec.ts`, `e2e/reader-markdown.spec.ts`, `e2e/groups.spec.ts`.

## Collection groups

**App domain:** Library

A group is a folder of collections. The home page lists groups first.

| Role | Path | Function |
| --- | --- | --- |
| Library page | `src/app/(index)/page.tsx` | `loadData` |
| Client | `src/lib/data-layer.ts` | `getAllGroups` |
| API | `api/src/routes/groups.ts` | `GET /`, `POST /`, `PUT /:id`, `DELETE /:id` |

`collection_groups` is language-agnostic. Import can target a group through `importGroupId`.

## Lesson progress

**App domain:** Library

Scroll in the reader writes progress. `progressWriter` waits 1 second between writes.

| Role | Path | Function |
| --- | --- | --- |
| Reader | `src/components/MarkdownReader/index.tsx` | `progressWriter`, `handleScroll` |
| Client | `src/lib/data-layer.ts` | `updateLessonProgress` |
| API | `api/src/routes/lessons.ts` | `PUT /:id/progress` |

The route updates `lessons.progress_scrollPosition`, `progress_percentComplete`, and `lastReadAt`. It also bumps `collections.lastReadAt`. Continue Reading uses a lesson under 95 percent complete.

Cloud product analytics records visible opens, active reading time, progress and completion through `src/lib/use-reading-activity.ts`. Effective reading requires 60 visible seconds after reader interaction. Completion also requires newly reaching 90 percent or reaching a short lesson's visible end. Restoring a saved position does not complete the lesson.

## Import

**App domain:** Library

The Import menu on the home page is the entry. Readfox and its Beta site show YouTube subtitles as Coming soon. Destination group is `importGroupId` on `src/app/(index)/page.tsx`.

```mermaid
flowchart TD
  menu[Import menu] --> epub[".epub file"]
  menu --> md[".md file or paste"]
  menu --> url[Web URL]
  menu --> yt[YouTube URL]
  menu --> audio[Audio file]
  epub --> epubApi["POST /api/import/epub"]
  md --> coll["POST /api/collections"]
  coll --> lesson["POST /api/collections/:id/lessons"]
  url --> extract["POST /api/extract-url"]
  extract --> coll
  yt --> resolve["POST /api/import/youtube/resolve"]
  resolve --> importYt["POST /api/import/youtube"]
  audio --> audioApi["POST /api/import/audio"]
  audioApi --> worker[transcribe-worker]
```

### EPUB

| Role | Path | Function |
| --- | --- | --- |
| Home | `src/app/(index)/page.tsx` | `handleFileChange` |
| Client | `src/lib/data-layer.ts` | `importEpub` |
| API | `api/src/routes/import.ts` | `POST /epub` |
| Parser | `api/src/lib/epub-parser.ts` | `parseEpub` |

One collection, one lesson per chapter. Caps: 50 MB body, 100 MB uncompressed. XML uses namespace-aware parsing and declared encodings. Archive paths decode URI escapes once and resolve relative to the OPF or chapter.

Images and EPUB 2/3 covers are stored in `image_assets`, keyed by `(userId, id)`. Each image is at most 5 MiB; each import permits at most 512 images and 50 MiB of image bytes. PNG, JPEG, GIF, WebP, SVG and AVIF are accepted after type validation. Images and their metadata count toward the lesson-content storage allowance. The collection, lessons and assets commit together.

`GET /api/assets/:id` checks the owner, sends a validated image MIME type with `nosniff` and private caching, and sandboxes SVG. Reader images and collection covers use the runtime API origin. GFM tables scroll within the reader and retain word lookup in cells. Collection and account deletion remove their assets.

### Paste and markdown

| Role | Path | Function |
| --- | --- | --- |
| Modal | `src/components/PasteImportModal/index.tsx` | `handleSave` |
| Client | `src/lib/data-layer.ts` | `createStandaloneLesson`, `addLessonToCollection` |
| API | `api/src/routes/collections.ts` | `POST /`, `POST /:id/lessons` |
| Words | `api/src/lib/html-to-markdown.ts` | `countWords`, `buildSegmentWords` |

`api/src/lib/image-assets.ts` converts HTML fragments and embedded data images before lesson writes. It uses the Markdown AST to keep code examples intact. Image references copied to another collection receive new owned assets, so deleting the source collection keeps the copied lesson readable.

`createStandaloneLesson` creates a collection, then a lesson. If the lesson write fails, the client deletes the collection.

### Web URL

| Role | Path | Function |
| --- | --- | --- |
| Modal | `src/components/WebImportModal/index.tsx` | `handleExtract`, `handleSave` |
| Client | `src/components/WebImportModal/utils.ts` | `extractArticle` |
| API | `api/src/routes/extract-url.ts` | `POST /` |
| Fetch | `api/src/lib/safe-fetch.ts` | `safeFetch` |

Mozilla Readability extracts the article. Then the paste path stores it. Fail codes: `INVALID_URL`, `FETCH_FAILED`, `NO_CONTENT`, `rate_limited`.

### YouTube transcript

| Role | Path | Function |
| --- | --- | --- |
| Modal | `src/components/YouTubeImportModal/index.tsx` | `handleResolve`, `handleImport` |
| Client | `src/lib/data-layer.ts` | `resolveYouTubeTranscript`, `importYouTubeTranscript` |
| API | `api/src/routes/youtube-import.ts` | `POST /resolve`, `POST /` |
| Transcript | `api/src/lib/youtube-transcript.ts` | `parseJson3Transcript` |

The lesson stores `sourceType = 'youtube'`, `sourceMeta`, and caption `segments` as JSON. This is not `transcript_segments`. The reader uses the YouTube iframe, not Listen-along.

### Audio

| Role | Path | Function |
| --- | --- | --- |
| Home | `src/app/(index)/page.tsx` | `handleAudioFileChange` |
| Client | `src/lib/data-layer.ts` | `importAudio` |
| API | `api/src/routes/import.ts` | `POST /audio` |
| Worker | `api/src/lib/transcribe-worker.ts` | `transcribeNextPending`, `applyTranscript` |

The lesson starts with `transcriptionStatus = 'pending'`. The worker needs `TRANSCRIBE_WORKER=1`. After three ASR failures the status is `error`.

### Starter texts

See [Onboarding](onboarding.md). Seed is `POST /api/starter/seed`.

On native iPhone, the Library uses a large title, one action strip and a search row. Reader chat opens from its toolbar; it has no floating button.

Continue Reading resumes the most recently started readable unfinished chapter. Search and onboarding hide the card. The native phone reader hides its toolbar on downward scroll, reveals it on upward scroll or blank tap, and retains a progress hairline. Reduce Motion removes the slide and press effects.

## Reader appearance

The read page mounts `ReaderTypographyFab`. Its non-modal panel writes each change to the existing browser prose-style store. Global and per-language overrides resolve field by field. ReaderArticle, TranscriptReader, and ListenAlong subscribe to that store. Font family, paragraph spacing, page width, alignment, and paper theme update immediately. Annotated lines keep the minimum ruby leading. The draggable button stores its edge and vertical ratio separately.

## Photo OCR import

Import → Scan / Photo OCR opens `PhotoImportModal`. The API resolves access;
cloud Free and Pro (`cloud`) see an upgrade card for Pro+ (`plus`) or Max.
Self-hosts and administrators also have access. Camera capture and multi-file
selection work through standard file inputs. Each batch has 1–10 pages.

The client compresses each page to JPEG (longest edge 1600px), then sends one
vision request per page. The response contains verbatim Markdown and normalized
figure boxes. The client crops figures with 2% padding, uploads original pages
and crops privately, and replaces figure placeholders. A review step allows
editing the title and text before the existing collection/lesson endpoints save
an owned `sourceMeta.originalPages` array. OCR does not correct dialect spelling.

`photo-ocr.ts` reserves attempts atomically in `usage_counters` before the
provider call: 50 pages per UTC day for Plus, 150 for Max and exemptions. Failed
provider attempts count. Private files use hashed tenant directories and UUID
filenames; reads use the authenticated tenant and return 404 across tenants.
Storage is limited to 256 MiB / 3000 images per account. Account deletion removes
the directory. Uploaded pages remain until account deletion, including abandoned
imports. The privacy policy describes the provider transfer and private storage.

The reader header opens the original-page dialog with page selection and zoom.
Cropped figures open the same dialog. Native route policy permits these endpoints;
private image requests use `apiFetch` and temporary object URLs for bearer auth.

## Browser import

URL import upgrades arXiv abstract/PDF links to full HTML when available and falls back to the abstract. The Chrome Clipper posts rendered HTML or selected text to `POST /api/extract-url/clip`. Preview stores nothing; save atomically reserves collection, lesson and storage allowances and creates private user-owned rows. Extension CORS is scoped to this endpoint; cookie requests require the clipper header for extension origins.
