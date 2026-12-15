import photoOcr from './photo-ocr';
import nativeMedia from './native-media';
import nativeSession from './native-session';
import type { Hono } from 'hono';

import collections from './collections';
import assets from './assets';
import groups from './groups';
import knownWords from './known-words';
import studyPing from './study-ping';
import tatoeba from './tatoeba';
import tts from './tts';
import extractUrl from './extract-url';
import dictionary from './dictionary';
import journal from './journal';
import importRoutes from './import';
import youtubeImport from './youtube-import';
import anki from './anki';
import lessons from './lessons';
import vocab from './vocab';
import cloze from './cloze';
import review from './review';
import stats from './stats';
import profile from './profile';
import settings from './settings';
import starter from './starter';
import library from './library';
import readingFeed from './reading-feed';
import translate from './translate';
import explain from './explain';
import data from './data';
import journalCorrect from './journal-correct';
import llmStatus from './llm-status';
import tokens from './tokens';
import chat from './chat';
import llmOpenai from './llm-openai';
import billing from './billing';
import billingCn from './billing-cn';
import redeem from './redeem';
import invite from './invite';
import admin from './admin';
import byok from './byok';
import onboarding from './onboarding';
import learnerEvents from './learner-events';
import emailUnsubscribe from './email-unsubscribe';
import emailPreferences from './email-preferences';
import feedback from './feedback';
import sourceCount from './source-count';
import productAnalytics from './product-analytics';
import push from './push';
import vocabTestReports from './vocab-test-reports';
import bootstrap from './bootstrap';
import annotations from './annotations';

export type RouteMount = {
  /** Mount prefix, exactly as `app.route()` receives it. */
  readonly prefix: string;
  /** The mounted sub-app. */
  readonly app: Hono;
};

/**
 * Every mounted API route module, in mount order.
 *
 * `index.ts` iterates this table to build the served app, and
 * `scripts/gen-openapi.ts` iterates the same table to enumerate endpoints.
 * One table means the published OpenAPI document cannot drift from the routes
 * the app actually serves. Add a new module here, never in `index.ts`.
 *
 * Two things `index.ts` serves stay outside this table, because neither is a
 * route module:
 *
 * - `/health`. `extraEndpoints` in `lib/openapi/annotations.ts` carries it, so
 *   the document holds it.
 * - `/api/auth/*`, which is Better Auth's own handler, in cloud mode only.
 *   Better Auth owns that contract and documents it, so our document leaves it
 *   out on purpose. See `lib/openapi/description.md`.
 *
 * The drift gate reads this table plus `extraEndpoints`. It therefore cannot
 * see a route that `index.ts` registers directly, so register routes here.
 */
export const routeMounts: readonly RouteMount[] = [
  { prefix: '/api/annotations', app: annotations },
  { prefix: '/api/native-session', app: nativeSession },
  { prefix: '/api/native-media', app: nativeMedia },
  { prefix: '/api/collections', app: collections },
  { prefix: '/api/assets', app: assets },
  { prefix: '/api/groups', app: groups },
  { prefix: '/api/known-words', app: knownWords },
  { prefix: '/api/study-ping', app: studyPing },
  { prefix: '/api/tatoeba', app: tatoeba },
  { prefix: '/api/tts', app: tts },
  { prefix: '/api/extract-url', app: extractUrl },
  { prefix: '/api/dictionary', app: dictionary },
  { prefix: '/api/journal', app: journal },
  { prefix: '/api/import', app: importRoutes },
  { prefix: '/api/import', app: photoOcr },
  { prefix: '/api/import/youtube', app: youtubeImport },
  { prefix: '/api/anki', app: anki },
  { prefix: '/api/lessons', app: lessons },
  { prefix: '/api/vocab', app: vocab },
  { prefix: '/api/vocab-test-reports', app: vocabTestReports },
  { prefix: '/api/cloze', app: cloze },
  { prefix: '/api/review', app: review },
  { prefix: '/api/profile', app: profile },
  { prefix: '/api/stats', app: stats },
  { prefix: '/api/settings', app: settings },
  { prefix: '/api/starter', app: starter },
  { prefix: '/api/library', app: library },
  { prefix: '/api/reading-feed', app: readingFeed },
  { prefix: '/api/translate', app: translate },
  { prefix: '/api/explain', app: explain },
  { prefix: '/api/data', app: data },
  { prefix: '/api/journal-correct', app: journalCorrect },
  { prefix: '/api/llm-status', app: llmStatus },
  { prefix: '/api/tokens', app: tokens },
  { prefix: '/api/chat', app: chat },
  { prefix: '/api/llm/openai', app: llmOpenai },
  { prefix: '/api/billing/cn', app: billingCn },
  { prefix: '/api/redeem', app: redeem },
  { prefix: '/api/invite', app: invite },
  { prefix: '/api/billing', app: billing },
  { prefix: '/api/admin', app: admin },
  { prefix: '/api/byok', app: byok },
  { prefix: '/api/onboarding', app: onboarding },
  { prefix: '/api/learner-events', app: learnerEvents },
  { prefix: '/api/email/unsubscribe', app: emailUnsubscribe },
  { prefix: '/api/email/preferences', app: emailPreferences },
  { prefix: '/api/feedback', app: feedback },
  { prefix: '/api/source-count', app: sourceCount },
  { prefix: '/api/product-analytics', app: productAnalytics },
  { prefix: '/api/push', app: push },
  { prefix: '/api/bootstrap', app: bootstrap },
];
