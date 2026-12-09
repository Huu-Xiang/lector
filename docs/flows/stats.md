# Stats domain

Native iPhone shows a count milestone for a sparse vocabulary history. The ratio bar uses Known plus Learning as its denominator; Total also includes saved new words. Wider screens retain the growth chart.

On iPhone, a collapsed weekly reading leaderboard appears first, followed by four totals and the tracked vocabulary trend. Open Activity, Areas of Fluency, or Details for the other charts. Only one group stays open at a time. Its summary and help text sit below the group title in smaller type. The vocabulary test has separate results. The header can export a PNG recap of the last seven local dates when reading data exists.

## Weekly reading leaderboard

Web opens on the weekly reading leaderboard. The header lists Weekly leaderboard first and My stats second; My stats opens personal statistics without changing sidebar navigation. `src/components/WeeklyLeaderboard` uses `src/lib/leaderboard.ts` to load `GET /api/stats/leaderboard` independently of the personal statistics requests. The iOS card keeps rank or the unranked reading prompt visible while its list is collapsed. Readers without neighbors see the top readers by default, without a list toggle. An empty board shows a reset prompt.

The API aggregates `dailyStats` across languages for Monday through Sunday in UTC. `api/src/lib/leaderboard.ts` ranks by reading minutes, then words, then user ID; only public fields leave the server. Participants use a deterministic anonymous fox number until they explicitly save a nickname. Opt-out removes a participant from all lists and totals. A visible current user participates even at zero minutes. The neighboring list clamps to five rows; the top list stops at twenty.

The lifecycle sweep reuses the same date keys and ranking for the completed week. Eligible readers above 15 minutes receive a recap; the top three above 25 minutes receive a single-use gift code. Award counts appear on the leaderboard. These date keys are learner-local daily aggregates, not timestamped UTC reading sessions.

This domain counts activity for the day, streaks, and fluency. Topic domains on the radar are not app domains. See `api/src/lib/domains.ts`.

## Daily stats

**App domain:** Stats

```mermaid
flowchart TD
  tap[Word tap] --> lookups["PUT /api/stats/today dictionaryLookups"]
  save[Save or Known] --> words["PUT /api/stats/today newWordsSaved or wordsMarkedKnown"]
  review[Cloze review] --> cloze["PUT /api/stats/today clozePracticed"]
  dictHit[GET /api/dictionary/lookup] --> ping[recordStudySessionPing]
  gloss[POST /api/translate/gloss] --> ping
  ping --> daily[dailyStats.sessionStartedAt]
```

| Role | Path | Function |
| --- | --- | --- |
| Client | `src/lib/data-layer.ts` | `incrementDailyStat`, `getTodayStats`, `getStreak`, `getFluencyStats` |
| Dates | `src/lib/dates.ts` and `api/src/lib/dates.ts` | `getTodayDate` |
| Streak | `src/lib/streak.ts` and `api/src/lib/streak.ts`, `api/src/lib/daily-goal.ts` | `computeStreaks`, `goalDateSet`, `readDailyGoal` |
| API | `api/src/routes/stats.ts` | `GET /today`, `PUT /today`, `GET /streak`, `GET /fluency` |
| Ping | `api/src/lib/study-session.ts` | `recordStudySessionPing` |
| Ping route | `api/src/routes/study-ping.ts` | `GET /`, `POST /` |

A day counts toward the streak when the daily goal is met (`dailyGoal`: reading minutes or words reviewed; default 5 minutes). Days before `goalStreakSince` count with any lookup, practice or reading minute. The daily goal editor on web and iPhone uses Reading and Review tabs, a logarithmic slider, quick ticks and a numeric input. Targets are integers: 1–500 minutes or 1–999 words. Dragging previews the goal; releasing, a keyboard commit, a quick tick or input blur saves it. Settings opens the same editor. The streak response includes both app-wide progress amounts so switching units previews the correct count. Failed writes restore the saved goal and offer a retry. Do not compute a streak on a page.

The reader writes `minutesRead` from its visible activity clock. Readfox also reports aggregate reading starts, progress and completions separately from daily stats. A restored position can establish the progress baseline. Effective reading requires visible, recent interaction and a full active minute.

`POST /api/study-ping` is for scripts. The UI does not call it. Dictionary and translate routes stamp the session on the server.

### Tables

`dailyStats` on `(userId, date, language)`.

### Tests

`e2e/stats.spec.ts`, `e2e/activity-heatmap.spec.ts`, `e2e/fluency.spec.ts`.

## Fluency radar

**App domain:** Stats

The classifier is a background worker. It is not on the tap path.

```mermaid
flowchart TD
  boot[CLASSIFY_WORKER=1] --> worker[classify-worker]
  worker --> pending["knownWords.domain IS NULL"]
  pending --> classify[word-classifier]
  classify --> apply[UPDATE domain]
  stats[GET /api/stats/fluency] --> derive[deriveDomainFluency]
  derive --> radar[DomainFluencyRadar]
```

| Role | Path | Function |
| --- | --- | --- |
| Stats page | `src/app/stats/page.tsx` | `getFluencyStats` |
| Radar | `src/components/DomainFluencyRadar/index.tsx` | `DomainFluencyRadar` |
| Worker | `api/src/lib/classify-worker.ts` | `selectPending`, `applyResults` |
| LLM tags | `api/src/lib/word-classifier.ts` | `classifyWords` |
| Axes | `api/src/lib/domains.ts` | `DOMAINS`, `deriveDomainFluency` |
| API | `api/src/routes/stats.ts` | `GET /fluency` |

The worker classifies only states `level1` to `level4` and `known`. It does not classify `new` or `ignored`. After the worker sets a domain, it does not rewrite it. Invalid output from the LLM stays `NULL` and retries. `general` is valid but is not a radar axis.

### Tables

`knownWords.domain`, `classify_batches`.

Tests: `e2e/domain-fluency-radar.spec.ts`.

Native iPhone pages fill the viewport with 16px insets. Vocabulary chart labels use at least 12px; the range picker sits below its heading.
