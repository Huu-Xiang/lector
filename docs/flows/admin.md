# Admin domain

Admin is the operator dashboard. It exists in cloud mode only. `requireAdmin` gates every `/api/admin` route.

## Admin member list

**App domain:** Admin

The admin page loads a summary and a member list.

| Role | Path | Function |
| --- | --- | --- |
| Page | `src/app/admin/page.tsx` | Admin page |
| Client | `src/lib/admin-client.ts` | `getAdminSummary`, `getAdminUsers`, `getAuditLog` |
| API | `api/src/routes/admin.ts` | `GET /summary`, `GET /users`, `GET /audit` |
| Gate | `api/src/lib/admin.ts` | `makeRequireAdmin`, `isAdmin` |

`LECTOR_ADMIN_EMAILS` is the allow list. A non-admin gets 403.

Each row shows plan, status, last active, library size, and month usage.

## Admin trends

**App domain:** Admin

The Trends section shows daily totals for 7, 30 or 90 days.

| Role | Path | Function |
| --- | --- | --- |
| Page | `src/app/admin/Trends.tsx` | Trends section |
| Client | `src/lib/admin-client.ts` | `getAdminTrends` |
| API | `api/src/routes/admin.ts` | `GET /trends?days=7\|30\|90` |
| Logic | `api/src/lib/admin-trends.ts` | `buildAdminTrends` |

It counts only totals. Admin and billing-exempt accounts are left out.

- Active learners and lookups come from `dailyStats`, which uses each learner's time zone.
- Signups, Free AI translations (`usage_counters`) and RMB orders (`cn_orders`) use UTC days.
- Paid AI calls are counted per month only, so the chart leaves them out.

## AI timing

**App domain:** Admin

The AI timing table shows, for each task label, the AI call count, p50, p95, max, first-token time, cache or dictionary hit rate, errors and timeouts. The range is today, 7, 30 or 90 days.

| Role | Path | Function |
| --- | --- | --- |
| Page | `src/app/admin/AiTiming.tsx` | AI timing table |
| Client | `src/lib/admin-client.ts` | `getAiTiming` |
| API | `api/src/routes/admin.ts` | `GET /ai-timing?days=1\|7\|30\|90` |
| Logic | `api/src/lib/ai-timing.ts` | `aiTimingReport` |

The counts are anonymous. Labels are described in [Translation](translation.md#ai-timing). The `prefetch` label counts lesson prefetch apart from taps.

## Product email switch

**App domain:** Admin

One switch turns every lifecycle mail on or off. Auth mail ignores it.

| Role | Path | Function |
| --- | --- | --- |
| API | `api/src/routes/admin.ts` | `GET /email-switch`, `PUT /email-switch` |
| Setting | `api/src/lib/app-settings.ts` | `productEmailsSetting`, `setProductEmails` |
| Sender | `api/src/lib/lifecycle-email.ts` | `sweepLifecycleEmails` |

The value lives in `app_settings`. Until an admin sets it, `LIFECYCLE_EMAILS=1` turns the mail on. Each change writes a `product_emails` row to the audit log. The send rules are in [Auth](auth.md#lifecycle-email).

## Anonymous source counts

**App domain:** Admin

The Trends page lists visits and sign-ups per traffic source. The counts hold no user id, IP, referrer URL or user agent.

| Role | Path | Function |
| --- | --- | --- |
| Visit | `api/src/routes/source-count.ts` | `POST /api/source-count` |
| Store | `api/src/lib/source-counts.ts` | `recordSourceEvent`, `sourceReport` |
| Report | `api/src/lib/admin-trends.ts` | `buildAdminTrends` (`sources`) |

- The visit route is public. The session and billing gates skip it.
- It skips bots and requests that carry a session cookie. The limiter allows 20 per minute for each visitor address (`X-Forwarded-For`) and 600 per minute for the whole route.
- A sign-up count (`signup`) is written by the sign-up hooks from the first-visit cookie.
- A row is one count per UTC date, source, language group and event, in `source_counts`.
- The browser maps the referrer host (or `utm_source`) to a name on a fixed list (`SOURCES` in `src/lib/traffic-source.ts`): search engines, AI assistants, social and community sites, `email`, `campaign` (an unmatched `utm_source`), `other` (an unknown host) and `direct`. No raw host is sent or stored.
- The browser language maps to a fixed group (`LANGS`): 16 languages and `other`.
- `api/src/lib/source-list.ts` mirrors both lists. The route answers 400 for any value off the list. A parity test keeps the two copies equal.
- Rows written before the lists grew keep their old values (`zh` or `other`; `other` for sites now named). Nothing is migrated.
- Trends groups the source counts by search, AI search, social, campaign, direct and other. The sign-up rate divides counts within the selected period; sign-ups and visits do not necessarily refer to the same people. Invites count known, non-excluded invitees at claim time, can overlap other groups, and have no visit count.
- Trends also groups `quota_hit`, `import_finished` and `content_selected` aggregate events by feature for the selected UTC dates.
- Trends shows vocab-test events by learning language and core-feature event counts. Completion is finished events divided by started events in the selected range, not a matched cohort.

## Product analytics

**App domain:** Admin

The Product analytics panel shows UTC daily totals and sign-up cohorts whose registration dates fall inside the selected date range. It displays collection coverage, the last maintenance run, and write failures since startup. Download JSON exports dimensions, counts, and token coverage. The launch cohort lookup measure uses learner-local days from `dailyStats` and appears separately from exact UTC return metrics.

| Role | Path | Function |
| --- | --- | --- |
| Page | `src/app/admin/ProductAnalytics.tsx` | Totals, cohorts, and aggregate download |
| Client | `src/lib/admin-client.ts` | `getProductAnalytics` |
| API | `api/src/routes/admin.ts` | `GET /product-analytics`, `POST /product-analytics/search` |
| Store | `api/src/lib/product-analytics.ts` | Collection, maintenance, and reporting |

Public page views require a visible page and trusted pointer, touch, keyboard or wheel activity. Known crawlers and automated browsers are excluded. The older source report now uses the same engagement rule for new first visits. First-touch source cookies are set before engagement, so sign-up attribution survives navigation. Anonymous requests also require a trusted origin and the current engagement protocol header. These rules reduce automated traffic but cannot prove that every counted visitor is human. Raw server requests remain a separate measure. Historical source totals keep their original definition. Domain-form UTM sources such as `chatgpt.com` map to the known source category. Unknown campaigns remain `campaign`. Product events contain allowlisted categories, and the admin API returns aggregates. Detailed records and account-linked attribution expire after 90 days or account deletion. Aggregates remain for up to 24 months. Beta and production keep separate reports.

An operator can upload an authorized Search Console or Bing Webmaster Tools report in the Product analytics panel. The panel sends the JSON to `POST /api/admin/product-analytics/search`. Import up to 2,500 rows and 512 KB per request. Include a date, public landing page, clicks, and impressions in each row. Include the query when the search platform provides it. A repeated import updates matching rows. Reports can cover partial ranges.

```json
{
  "source": "google_search_console",
  "rows": [
    {
      "date": "2026-11-13",
      "page": "/books/en",
      "query": "English graded readers",
      "clicks": 2,
      "impressions": 10
    }
  ]
}
```

For Bing data, use `bing_webmaster_tools` as the source. Imported rows reflect the scope of the authorized report. An empty search section indicates that this range has no imported data.

## Admin support action

**App domain:** Admin

Each support write hits the audit log.

```mermaid
flowchart TD
  Page[Admin page] --> Client[admin-client.ts]
  Client --> Route["POST /api/admin/users/:id/..."]
  Route --> Gate[requireAdmin]
  Gate --> Flag[admin_account_flags]
  Gate --> Audit[admin_audit_log]
```

| Action | Client | Route |
| --- | --- | --- |
| Suspend | `suspendUser` | `POST /users/:id/suspend` |
| Restore | `restoreUser` | `POST /users/:id/restore` |
| Comp | `compUser` | `POST /users/:id/comp` |
| Uncomp | `uncompUser` | `POST /users/:id/uncomp` |
| Export | `exportUser` | `GET /users/:id/export` |
| Reset MFA | `resetMfa` | `POST /users/:id/reset-mfa` |
| Password reset | `sendPasswordReset` | `POST /users/:id/password-reset` |
| Resend confirmation | `resendVerification` | `POST /users/:id/resend-verification` |
| Force confirmation | `forceVerify` | `POST /users/:id/verify` |
| Revoke sessions | `revokeSessions` | `POST /users/:id/revoke-sessions` |
| Resync Paddle | `resyncPaddle` | `POST /users/:id/resync-paddle` |

Export uses `buildUserExport`. See [Data](data.md).

Comp writes a flag. It does not create a Paddle row. The entitlements engine treats the flag as a paid plan.

### Tables

`admin_account_flags`, `admin_audit_log`. The unused `admin_impersonation` table stays in the schema.

## Reading sources

`GET /api/admin/summary` adds `readingSources`. Library holders include collections and standalone lessons; books count once per shelf. Active readers need positive lesson percent or scroll progress. Public library IDs take precedence over feed IDs and HTTPS cover URLs. The four chart groups are mutually exclusive: public without personal, personal without public, both, and feed only. Feed users who also read books appear in the relevant book group; inclusive source totals remain available in the response. All collection joins include the tenant ID.
