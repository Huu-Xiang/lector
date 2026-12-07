# Onboarding domain

Native phone setup uses a bottom action dock, animated step pills, and haptic selection badges. Recommendations show book covers and suppress external review links. The native vocabulary test uses its app shell even without a cloud session; setup entry hides language tabs and public SEO/footer content. Test result actions stack on phones.

Recommendation covers retain a 3:4 aspect ratio, and native setup back actions use the primary tint.

Onboarding is the product name for first-run setup. This domain picks a language and seeds starter texts. It then runs a short guided lesson. It also creates 3 cloze cards.

## Language setup

**App domain:** Onboarding

```mermaid
sequenceDiagram
  actor User
  participant Guard as SetupGuard
  participant Setup as Setup page
  participant DL as data-layer
  participant Onb as onboarding.ts
  participant Read as ReadPage
  participant Practice as PracticePage

  User->>Guard: First visit
  Guard->>DL: getSetting targetLanguage
  alt Missing language
    Guard->>Setup: /setup
  end
  User->>Setup: Pick language then Start
  Setup->>DL: seedStarterContent
  DL->>Onb: POST /api/starter/seed
  Setup->>Onb: startOnboarding
  Setup->>Read: /read/:id?onboarding=1
  Note over Read: A lookup saves the word. With auto-save off, pick level 1 to 4
  Read->>DL: createOnboardingCloze
  Read->>Practice: /practice?onboarding=1
  Practice->>DL: getOnboardingCloze
  Practice->>Onb: completeOnboarding
```

### Key files

| Role | Path | Function |
| --- | --- | --- |
| Guard | `src/components/SetupGuard/index.tsx` | `SetupGuard` |
| Setup | `src/app/setup/page.tsx` | `handleContinue` |
| Client | `src/lib/onboarding.ts` | `getOnboardingSnapshot`, `startOnboarding`, `skipOnboarding`, `completeOnboarding`, `recordLearnerEvent` |
| Starter client | `src/lib/data-layer.ts` | `seedStarterContent`, `getStarterStatus`, `createOnboardingCloze`, `getOnboardingCloze` |
| Coach | `src/components/OnboardingCoach/index.tsx` | `OnboardingCoach` |
| Chosen book | `src/lib/pending-book.ts` | `readPendingBook`, `writePendingBook`, `registerHrefForBook` |
| API | `api/src/routes/onboarding.ts` | `GET /`, `POST /start`, `POST /skip`, `PATCH /`, `POST /complete` |
| Starter API | `api/src/routes/starter.ts` | `GET /status`, `POST /seed` |
| Cloze | `api/src/routes/cloze.ts` | `POST /onboarding`, `GET /onboarding` |
| Content | `api/src/lib/starter-content.ts` | `loadStarterContent`, `hasStarterContent` |
| Packs | `languages/<code>/content/starter/` | markdown plus `manifest.json` |

### Branches

- On phones, setup puts translation and learning languages in a compact grid with a sticky action row. The iPhone app uses text labels in the picker and smaller help text below section titles.

- Skip to library records `skipped` and does not run the guided lesson.
- While the guide is `in_progress`, the reader shows the coach on any lesson in the guide's language, so "Next lesson" does not drop it. Only the recommended lesson records `lesson.opened`.
- A public `/books` page links to `/register?book=<language>/<slug>`. The register page stores the book in `localStorage`. Setup then starts the guided lesson with that book and does not show the recommendations. After a skip, `PendingBookOpener` opens the book on the library page.
- For a Russian native language, setup preselects English if it is ready. A book picked on the public hub or an explicit target choice takes priority. With no reading level, the English recommendations start at A1 for this pair.
- Seed is once per user and language (`settings` key `starterSeeded:{lang}`). Delete of starter does not re-seed.
- Other collections in that language return `library-not-empty`.
- Phrase saves do not create cloze cards for Onboarding.
- Practice needs 3 words that the user saved. It also needs 3 cards. Else the page shows a recovery empty state.
- Cloud `AuthGuard` runs before `SetupGuard`.

### Tables

`settings`, `learner_profiles`, `onboarding_progress`, `learner_events`, `collections`, `lessons`, `clozeSentences`, `vocab`.

### Tests

`e2e/onboarding.spec.ts`, `e2e/public-books.spec.ts`, `e2e/language-setup.spec.ts`, `e2e/starter-content.spec.ts`.

## Add a language

**App domain:** Onboarding

The picker lists only the languages that the account opted into. **Add a language** expands the rest of the registry inside the same menu. A selection there switches to that language, and the API opts the account in on the write.

```mermaid
sequenceDiagram
  actor User
  participant Pick as LanguageSelector
  participant DL as data-layer
  participant API as settings.ts
  participant EL as enabled-languages.ts

  User->>Pick: Open the picker
  Pick->>DL: getSetting enabledLanguages
  User->>Pick: Add a language then pick one
  Pick->>DL: setSetting targetLanguage
  DL->>API: PUT /api/settings/targetLanguage
  API->>EL: ensureLanguageEnabled
  EL->>API: enabledLanguages gains the code
  Pick->>DL: seedStarterContent
```

### Key files

| Role | Path | Function |
| --- | --- | --- |
| Picker | `src/components/LanguageSelector/index.tsx` | `LanguageSelector` |
| Settings | `src/app/settings/components/LanguagesSettings/index.tsx` | `LanguagesSettings` |
| Hook | `src/utils/hooks.ts` | `useEnabledLanguages` |
| Shared list | `languages/enabled.ts` | `normalizeEnabledLanguages`, `availableLanguages` |
| API | `api/src/lib/enabled-languages.ts` | `readEnabledLanguages`, `ensureLanguageEnabled` |
| Backfill | `api/src/db.ts` | `migrateEnabledLanguages` |

### Branches

- Every writer of `targetLanguage` opts the account in. Onboarding, the picker and a restore all take that path.
- The active language is always listed, whatever the stored list holds.
- Settings, then Languages, adds a language without a switch.
- The same section removes a language from the list.
- Remove keeps the words, texts and cards of that language.
- An account from before this flow gets a list at boot. The list holds its target language plus every language its rows carry.

### Tables

`settings`.

### Tests

`e2e/language-opt-in.spec.ts`, `api/src/db-enabled-languages.test.ts`, `api/src/routes/settings.test.ts`, `languages/enabled.test.ts`.

The setup form uses a full-height column, visible two-step progress and a bottom action bar with safe-area spacing.

A first saved word makes the review action available in the reader. Completing a normal practice or word-review answer also completes an active onboarding run.
