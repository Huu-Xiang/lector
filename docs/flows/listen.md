# Listen domain

ListenAlong publishes Media Session metadata and transport actions when the browser exposes the APIs. Audio seeking clamps to a finite positive duration; TTS exposes track controls without audio seeking. Unmount removes handlers, metadata and playback state.

The iOS shell also receives chapter and book metadata through NativeMediaControls. UIKit remote commands control both audio and TTS; five-second seeking is audio-only. Leaving ListenAlong clears Now Playing, disables commands, and deactivates the playback audio session. Older shells retain browser controls.

This domain is speech and audio lessons. YouTube captions share the Reader. They do not share the podcast player.

## Speak word

**App domain:** Listen

The drawer, the reader tap, and practice call `speak`.

```mermaid
flowchart TD
  speak[tts.speak] --> pack{pronunciation.audio}
  pack -->|none| stop[No speaker]
  pack -->|espeak| post["POST /api/tts"]
  pack -->|google| mode{lector-tts-mode}
  mode -->|browser| synth[speechSynthesis]
  mode -->|server| post
  post --> cache{TTS cache?}
  cache -->|hit| audio[audioContent]
  cache -->|miss| engine[espeak-ng or Google Cloud]
  engine --> audio
  post -->|fallback true| synth
```

### Key files

| Role | Path | Function |
| --- | --- | --- |
| Client | `src/lib/tts.ts` | `speak`, `speakWithServer`, `speakWithBrowser`, `hasAudio` |
| Settings | `src/app/settings/components/TTSSettings/index.tsx` | `TTSSettings` |
| API | `api/src/routes/tts.ts` | `POST /` |
| Cache | `api/src/lib/tts-cache.ts` | `getTtsCache`, `ttsCacheKey` |

Mode lives in `localStorage` key `lector-tts-mode`. Cloud Free with `ttsCharsPerMonth === 0` forces browser mode. A Google miss or absent key returns `{ fallback: true }`. Esperanto eSpeak does not fall back to the browser.

### Tables

No audio blob table. Meter is `usage_counters` for Google characters.

## Listen-along

**App domain:** Listen

Neural playback probes the EU edge and origin once, selects the edge only with a 20 ms advantage, sends up to five upcoming sentences as hints, and falls back to the origin for two minutes after edge failure. Status refreshes capabilities before their two-hour expiry. The exact POST /api/tts/edge-origin endpoint bypasses session, PAT, account and billing gates and instead requires a timestamped body-digest HMAC before cache or synthesis access.

Podcast import is the Library domain. Playback is this domain.

```mermaid
sequenceDiagram
  participant Read as ReadPage
  participant DL as data-layer
  participant API as lessons.ts
  participant Player as ListenAlong

  Read->>DL: getLesson
  Note over Read: transcriptionStatus done
  Read->>DL: getLessonSegments
  DL->>API: GET /api/lessons/:id/segments
  Read->>Player: listenMode on
  Player->>API: GET /api/lessons/:id/audio
  Note over API: Range, 206
  Player->>Player: createAudioUnitPlayer
```

| Role | Path | Function |
| --- | --- | --- |
| Reader | `src/app/read/[bookId]/page.tsx` | listen mode toggle |
| Player | `src/components/ListenAlong/index.tsx` | `ListenAlong` |
| Units | `src/components/ListenAlong/drill-player.ts` | `createAudioUnitPlayer` |
| Client | `src/lib/data-layer.ts` | `getLessonSegments`, `lessonAudioUrl` |
| API | `api/src/routes/lessons.ts` | `GET /:id/segments`, `GET /:id/audio` |
| Worker | `api/src/lib/transcribe-worker.ts` | `applyTranscript` |

Word tap pauses and opens the Translation drawer. Shadow mode repeats a unit.

Cloud analytics records actual playback and reports the audio element's end or error. Replaying a shadow unit during one playback session does not add another start.

Tables: `lessons`, `transcript_segments`. Files under `AUDIO_DIR`.

Tests: `e2e/audio-import.spec.ts`.

## YouTube captions

**App domain:** Listen. Import is the Library domain.

| Role | Path | Function |
| --- | --- | --- |
| Reader | `src/components/MarkdownReader/index.tsx` | youtube branch |
| Player | `src/components/YouTubePlayer/index.tsx` | `seekTo` |
| Cues | `src/components/MarkdownReader/TranscriptReader.tsx` | `onSeek`, `onWordClick` |

Cues live on `lessons.segments` JSON, not `transcript_segments`. Listen-along does not mount.

Tests: `e2e/youtube-transcript.spec.ts`.

ListenAlong preserves numbered Markdown headings and merges consecutive duplicate heading variants. Native playback uses a centered transport dock and toolbar chat.

Text ListenAlong checks authenticated `GET /api/tts/status` and uses `neural-tts-player.ts` with browser speech fallback. The voice popover selects browser speech or a server voice and plays bundled samples. `ttsVoiceGender` selects female or male; explicit server voice mappings take precedence. `src/lib/offline/tts-audio.ts` caches normalized sentences per account, language and gender at 1×. Local playback sets `playbackRate` and prefetches two sentences. Quota, unavailable service and offline misses use browser speech; `noAudio` never does.

The collection download control downloads sentence audio sequentially, records partial or complete progress, and supports cancellation, retry and clearing. Shared sentences remain while another book references them. Sign-out purges the audio cache with other downloaded book data. Blocked storage falls back to session memory.

Tests: `src/lib/offline/tts-audio.test.ts`, `src/components/ListenAlong/neural-tts-player.test.ts`, `e2e/neural-listen.spec.ts`.

The floating Aa panel on the read page also updates ListenAlong text live through the shared prose-style store. TranscriptReader uses the same font, width, spacing, alignment, and paper theme variables.
