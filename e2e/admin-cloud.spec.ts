import { test, expect, type Page, type Browser } from '@playwright/test';
import { readFileSync } from 'fs';
import path from 'path';
import { TICK_MS } from '../src/lib/reading-activity';

/**
 * Admin dashboard (#221), end to end against the admin cloud API on :3471
 * (LECTOR_ADMIN_EMAILS=operator@e2e.test). Asserts OUR gating + UI:
 *   - the operator account sees the Admin nav link and dashboard with every
 *     account listed; an ordinary account sees neither (403 + no link),
 *   - suspending an account locks it out of normal routes while data takeout
 *     stays open, and restoring it reopens access.
 *
 * Each account gets its own browser context (no sign-out dance), the standard
 * multi-user pattern; accounts persist server-side across the serial block.
 */

const ADMIN_API = `http://localhost:${process.env.E2E_ADMIN_API_PORT || '3471'}`;
const EMAILS_FILE = path.join(__dirname, '..', 'tmp', 'e2e-admin-data', 'emails.jsonl');

test.skip(!!process.env.E2E_EXTERNAL_SERVER, 'no admin-mode API in the external-server run');

const ADMIN_EMAIL = 'operator@e2e.test';
const USER_EMAIL = `member+${Date.now()}@e2e.test`;
const PASSWORD = 'admin-spec-password-123';

// The admin API masks addresses the same way: two letters, ***, then the domain.
const masked = (email: string) => `${email.slice(0, 2)}***${email.slice(email.lastIndexOf('@'))}`;

async function applyAdminEnv(page: Page) {
  await page.addInitScript((API_URL) => {
    window.__ENV__ = { API_URL, LECTOR_MODE: 'cloud' };
  }, ADMIN_API);
  await page.route('**/__env.js', (route) =>
    route.fulfill({
      contentType: 'application/javascript',
      body: `window.__ENV__ = ${JSON.stringify({ API_URL: ADMIN_API, LECTOR_MODE: 'cloud' })};`,
    }),
  );
}

/** A page in its own context (isolated cookies), pre-wired to the admin API. */
async function freshPage(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ serviceWorkers: 'block' });
  const page = await ctx.newPage();
  await applyAdminEnv(page);
  return page;
}

async function lastVerifyLink(address: string): Promise<string> {
  // The email write can lag the register response — poll the outbox briefly.
  for (let i = 0; i < 40; i++) {
    let contents = '';
    try {
      contents = readFileSync(EMAILS_FILE, 'utf8');
    } catch {
      /* file not created yet */
    }
    const mail = contents
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { to: string; subject: string; text: string })
      .reverse()
      .find((m) => m.to === address && /verify/i.test(m.subject));
    const url = mail?.text.match(/https?:\/\/\S+/)?.[0];
    if (url) return url;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`no verification email to ${address}`);
}

async function registerAndVerify(browser: Browser, name: string, email: string): Promise<Page> {
  const page = await freshPage(browser);
  await page.goto('/register');
  await page.getByTestId('register-name').fill(name);
  await page.getByTestId('register-email').fill(email);
  await page.getByTestId('register-password').fill(PASSWORD);
  await page.getByTestId('register-confirm-password').fill(PASSWORD);
  await page.getByTestId('register-submit').click();
  await expect(page.getByTestId('register-check-email')).toBeVisible();
  // The verify link auto-signs-in (Better Auth), establishing the session
  // cookie in this context.
  await page.goto(await lastVerifyLink(email));
  await page.waitForLoadState('networkidle');
  // Seed the account's language so SetupGuard doesn't bounce every navigation
  // to /setup (a fresh account has no target language yet). Authenticated via
  // the context's session cookie.
  const res = await page.request.put(`${ADMIN_API}/api/settings`, {
    data: { targetLanguage: 'af' },
  });
  expect(res.ok()).toBeTruthy();
  const language = await page.request.get(`${ADMIN_API}/api/settings/targetLanguage`);
  expect(await language.json()).toBe('af');
  await page.goto('/');
  await expect(page.getByTestId('free-books-btn')).toBeVisible();
  return page;
}

async function signIn(browser: Browser, email: string, suspended = false): Promise<Page> {
  const page = await freshPage(browser);
  await page.goto('/login');
  await page.getByTestId('login-email').fill(email);
  await page.getByTestId('login-password').fill(PASSWORD);
  await page.getByTestId('login-submit').click();
  await page.waitForURL((url) => url.pathname === '/');
  if (!suspended) await expect(page.getByTestId('free-books-btn')).toBeVisible();
  return page;
}

test.describe.serial('admin dashboard (#221)', () => {
  test('creates the operator and an ordinary account', async ({ browser }) => {
    await registerAndVerify(browser, 'Operator', ADMIN_EMAIL);
    await registerAndVerify(browser, 'Member', USER_EMAIL);
  });

  test('an ordinary account has no Admin link and is refused by the API', async ({ browser }) => {
    const page = await signIn(browser, USER_EMAIL);
    await expect(page.getByRole('link', { name: 'Admin' })).toHaveCount(0);

    const res = await page.request.get(`${ADMIN_API}/api/admin/users`);
    expect(res.status()).toBe(403);
    expect((await res.json()).error).toBe('admin_required');

    await page.goto('/admin');
    await expect(page.getByText(/don’t have access|don't have access/)).toBeVisible();
  });

  test('the operator sees the dashboard listing every account, and can search', async ({
    browser,
  }) => {
    const page = await signIn(browser, ADMIN_EMAIL);
    await expect(page.getByRole('link', { name: 'Admin' })).toBeVisible();
    await page.getByRole('link', { name: 'Admin' }).click();
    await page.waitForURL('**/admin');

    const readingSources = page.getByTestId('admin-reading-sources');
    await expect(readingSources).toBeVisible();
    await expect(readingSources).toContainText('Active readers (progress > 0)');
    await expect(readingSources).toContainText('All library holders (shelf)');
    await expect(readingSources).toContainText('0.0%');
    const table = page.locator('table');
    await expect(table.getByText(masked(ADMIN_EMAIL))).toBeVisible();
    await expect(table.getByText(USER_EMAIL)).toHaveCount(0);

    // Search filters the table down to the matching account (scope to the
    // table — the operator's own email also shows in the sidebar account menu).
    await page.getByPlaceholder(/search plan/i).fill(USER_EMAIL);
    const memberRow = table.locator('tbody tr').filter({ hasText: masked(USER_EMAIL) });
    await expect(memberRow).toHaveCount(1);
    await expect(table.getByText(masked(ADMIN_EMAIL))).toHaveCount(0);

    // Show reveals the full address; the server logs the reveal.
    await memberRow.getByRole('button', { name: 'Show' }).click();
    await expect(table.getByText(USER_EMAIL)).toBeVisible();

    const summary = await page.request.get(`${ADMIN_API}/api/admin/summary`);
    expect(summary.status()).toBe(200);
    expect((await summary.json()).users).toBeGreaterThanOrEqual(2);
  });

  test('the dashboard stays inside a narrow window', async ({ browser }) => {
    const page = await signIn(browser, ADMIN_EMAIL);
    await page.setViewportSize({ width: 1000, height: 700 });
    await page.goto('/admin');
    await expect(page.locator('table').first()).toBeVisible();
    // The account table is wider than the window; only its own box may scroll.
    await expect
      .poll(() =>
        page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        ),
      )
      .toBe(0);
    const main = await page.locator('main').boundingBox();
    expect(main!.x + main!.width).toBeLessThanOrEqual(1000);
  });

  test('trends show channel groups and empty event breakdowns', async ({ browser }) => {
    const page = await signIn(browser, ADMIN_EMAIL);
    await page.goto('/admin');
    await expect(page.getByRole('heading', { name: 'Channel groups' })).toBeVisible();
    await expect(page.getByRole('row', { name: /Invite/ })).toContainText('—');
    await expect(page.getByRole('heading', { name: 'Quota hits' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Import channels' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Content sources' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Vocab tests by language' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Core feature usage' })).toBeVisible();
  });

  test('password-reset drives the real Better Auth flow and is audit-logged', async ({
    browser,
  }) => {
    const operator = await signIn(browser, ADMIN_EMAIL);
    const users = (await (await operator.request.get(`${ADMIN_API}/api/admin/users`)).json())
      .users as Array<{ id: string; email: string }>;
    const member = users.find((u) => u.email === masked(USER_EMAIL))!;

    const res = await operator.request.post(
      `${ADMIN_API}/api/admin/users/${member.id}/password-reset`,
    );
    expect(res.status()).toBe(200);

    // The real engine (not a stub) sent a reset email to the member's address.
    await expect
      .poll(() =>
        readFileSync(EMAILS_FILE, 'utf8')
          .split('\n')
          .filter(Boolean)
          .some((l) => {
            const m = JSON.parse(l) as { to: string; subject: string };
            return m.to === USER_EMAIL && /reset/i.test(m.subject);
          }),
      )
      .toBe(true);

    // And the action is on the audit trail, attributed to the operator.
    const audit = (await (await operator.request.get(`${ADMIN_API}/api/admin/audit`)).json())
      .entries as Array<{ action: string; actorEmail: string; targetEmail: string }>;
    const entry = audit.find(
      (e) => e.action === 'password_reset' && e.targetEmail === masked(USER_EMAIL),
    );
    expect(entry?.actorEmail).toBe(ADMIN_EMAIL);
  });

  test('the operator can trigger the per-user Paddle resync action', async ({ browser }) => {
    const operator = await signIn(browser, ADMIN_EMAIL);
    let resyncedUserId: string | null = null;

    await operator.route(`${ADMIN_API}/api/admin/summary`, async (route) => {
      const response = await route.fetch();
      const summary = await response.json();
      await route.fulfill({ response, json: { ...summary, billingResyncAvailable: true } });
    });
    await operator.route('**/api/admin/users/*/resync-paddle', async (route) => {
      resyncedUserId = new URL(route.request().url()).pathname.split('/').at(-2) ?? null;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ customers: 1, subscriptions: 1, applied: 2, stale: 0 }),
      });
    });

    await operator.goto('/admin');
    const row = operator.locator('tbody tr').filter({ hasText: masked(USER_EMAIL) });
    await row.getByRole('button', { name: 'More actions' }).click();
    await row.getByRole('button', { name: 'Resync from Paddle' }).click();

    await expect.poll(() => resyncedUserId).not.toBeNull();
    await expect(
      operator.getByText(`Billing resynced from Paddle — ${masked(USER_EMAIL)}`),
    ).toBeVisible();
  });

  test('suspending an account locks it out; takeout stays open; restore reopens', async ({
    browser,
  }) => {
    const operator = await signIn(browser, ADMIN_EMAIL);
    const list = await operator.request.get(`${ADMIN_API}/api/admin/users`);
    const users = (await list.json()).users as Array<{ id: string; email: string }>;
    const member = users.find((u) => u.email === masked(USER_EMAIL))!;
    expect(member).toBeTruthy();

    const suspend = await operator.request.post(
      `${ADMIN_API}/api/admin/users/${member.id}/suspend`,
      { data: { reason: 'e2e abuse' } },
    );
    expect(suspend.status()).toBe(200);

    // The suspended member is locked out of normal routes; takeout stays open.
    const blockedMember = await signIn(browser, USER_EMAIL, true);
    const blocked = await blockedMember.request.get(`${ADMIN_API}/api/collections`);
    expect(blocked.status()).toBe(403);
    expect((await blocked.json()).error).toBe('account_suspended');
    expect((await blockedMember.request.get(`${ADMIN_API}/api/data`)).status()).toBe(200);

    const restore = await operator.request.post(
      `${ADMIN_API}/api/admin/users/${member.id}/restore`,
    );
    expect(restore.status()).toBe(200);

    // Usable again.
    const restoredMember = await signIn(browser, USER_EMAIL);
    expect((await restoredMember.request.get(`${ADMIN_API}/api/collections`)).status()).toBe(200);
  });

  test('the funnel page lists every step from sign-up to payment', async ({ browser }) => {
    const operator = await signIn(browser, ADMIN_EMAIL);
    await operator.goto('/admin');
    await operator.getByRole('link', { name: /Full conversion funnel/ }).click();
    await operator.waitForURL('**/admin/funnel');
    await expect(operator.getByTestId('funnel-step-signedUp')).toBeVisible();
    await expect(operator.getByTestId('funnel-step-paid')).toBeVisible();
  });

  test('records a verified registration and exposes only aggregate analytics to the operator', async ({
    browser,
  }) => {
    const operator = await signIn(browser, ADMIN_EMAIL);
    const endpoint = `${ADMIN_API}/api/admin/product-analytics?days=30`;
    const count = (
      rows: Array<{ event: string; dimensions: Record<string, string>; count: number }>,
      event: string,
      source?: string,
    ) =>
      rows
        .filter((row) => row.event === event && (!source || row.dimensions.source === source))
        .reduce((total, row) => total + row.count, 0);
    const before = await (await operator.request.get(endpoint)).json();

    const page = await freshPage(browser);
    await page.context().addCookies([
      { name: 'rf_src', value: 'reddit.en', url: ADMIN_API },
      { name: 'rf_product', value: 'zh-TW.launch', url: ADMIN_API },
    ]);
    const email = `analytics+${Date.now()}@e2e.test`;
    await page.goto('/register');
    await page.getByTestId('register-name').fill('Analytics Reader');
    await page.getByTestId('register-email').fill(email);
    await page.getByTestId('register-password').fill(PASSWORD);
    await page.getByTestId('register-confirm-password').fill(PASSWORD);
    await page.getByTestId('register-submit').click();
    await expect(page.getByTestId('register-check-email')).toBeVisible();
    await page.goto(await lastVerifyLink(email));

    const denied = await page.request.get(endpoint);
    expect(denied.status()).toBe(403);
    const after = await (await operator.request.get(endpoint)).json();
    expect(count(after.daily, 'registration_started', 'reddit')).toBe(
      count(before.daily, 'registration_started', 'reddit') + 1,
    );
    expect(count(after.daily, 'signup_created', 'reddit')).toBe(
      count(before.daily, 'signup_created', 'reddit') + 1,
    );
    expect(count(after.daily, 'signup_verified')).toBe(count(before.daily, 'signup_verified') + 1);
    expect(after.daily).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          event: 'signup_created',
          dimensions: expect.objectContaining({
            source: 'reddit',
            browserLanguage: 'en',
            uiLanguage: 'zh-TW',
            campaign: 'launch',
          }),
        }),
      ]),
    );
    expect(JSON.stringify(after)).not.toContain(email);

    await operator.goto('/admin');
    await expect(operator.getByRole('heading', { name: 'Product analytics' })).toBeVisible();
    const download = operator.waitForEvent('download');
    await operator.getByRole('button', { name: 'Download JSON' }).click();
    expect((await download).suggestedFilename()).toMatch(/^readfox-.*-analytics-.*\.json$/);
    await page.context().close();
    await operator.context().close();
  });

  test('counts ChatGPT arrivals only after visible user activity and skips automated visits', async ({
    browser,
    baseURL,
  }) => {
    const operator = await signIn(browser, ADMIN_EMAIL);
    const visitor = await freshPage(browser);
    await visitor.addInitScript(() =>
      Object.defineProperty(navigator, 'webdriver', { get: () => false }),
    );
    const posts: Array<{
      path: string;
      data: Record<string, unknown>;
      engaged: string | undefined;
      status: number;
    }> = [];
    visitor.on('response', (response) => {
      const request = response.request();
      const path = new URL(request.url()).pathname;
      if (
        request.method() !== 'POST' ||
        !['/api/source-count', '/api/product-analytics/public'].includes(path)
      )
        return;
      posts.push({
        path,
        data: request.postDataJSON(),
        engaged: request.headers()['x-readfox-engaged'],
        status: response.status(),
      });
    });
    try {
      await visitor.goto('/books/en?utm_source=chatgpt.com');
      await expect(visitor.locator('h1').first()).toBeVisible();
      await expect
        .poll(
          async () =>
            (await visitor.context().cookies()).find((cookie) => cookie.name === 'rf_src')?.value,
        )
        .toBe('chatgpt.en');
      await visitor.evaluate(() =>
        document.dispatchEvent(new Event('pointerdown', { bubbles: true })),
      );
      await visitor.waitForTimeout(300);
      expect(posts).toEqual([]);
      await visitor.keyboard.press('Tab');
      await expect.poll(() => posts.length).toBe(2);
      expect(posts).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            path: '/api/source-count',
            data: { source: 'chatgpt', lang: 'en' },
            engaged: '1',
            status: 204,
          }),
          expect.objectContaining({
            path: '/api/product-analytics/public',
            data: expect.objectContaining({
              data: expect.objectContaining({
                event: 'page_view',
                source: 'chatgpt',
                feature: 'books_language',
                language: 'en',
              }),
            }),
            engaged: '1',
            status: 204,
          }),
        ]),
      );
      const report = await (
        await operator.request.get(`${ADMIN_API}/api/admin/product-analytics?days=7`)
      ).json();
      expect(report.daily).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            event: 'page_view',
            dimensions: expect.objectContaining({ source: 'chatgpt' }),
          }),
        ]),
      );
      const rejected = await visitor.request.post(`${ADMIN_API}/api/product-analytics/public`, {
        headers: { origin: new URL(baseURL!).origin },
        data: { key: 'without-engagement', data: { event: 'page_view', feature: 'landing' } },
      });
      expect(rejected.status()).toBe(204);
      const automated = await freshPage(browser);
      try {
        const sent: string[] = [];
        automated.on('request', (request) => {
          if (
            request.method() === 'POST' &&
            /\/api\/(source-count|product-analytics\/public)$/.test(new URL(request.url()).pathname)
          )
            sent.push(request.url());
        });
        await automated.goto('/books/en?utm_source=chatgpt.com');
        await expect(automated.locator('h1').first()).toBeVisible();
        await automated.keyboard.press('Tab');
        await automated.waitForTimeout(300);
        expect(sent).toEqual([]);
      } finally {
        await automated.context().close();
      }
    } finally {
      await visitor.context().close();
      await operator.context().close();
    }
  });

  test('records an engaged short read in aggregate without including its private text', async ({
    browser,
  }) => {
    const operator = await signIn(browser, ADMIN_EMAIL);
    const learner = await signIn(browser, USER_EMAIL);
    const setting = await learner.request.put(`${ADMIN_API}/api/settings/targetLanguage`, {
      data: { value: 'af' },
    });
    expect(setting.ok()).toBeTruthy();
    const endpoint = `${ADMIN_API}/api/admin/product-analytics?days=30`;
    const read = async () => {
      const response = await operator.request.get(endpoint);
      expect(response.ok()).toBeTruthy();
      return (await response.json()) as {
        daily: Array<{ event: string; count: number; value: number }>;
      };
    };
    const count = (report: Awaited<ReturnType<typeof read>>, event: string) =>
      report.daily.reduce((total, row) => total + (row.event === event ? row.count : 0), 0);
    const minutes = (report: Awaited<ReturnType<typeof read>>) =>
      report.daily.reduce(
        (total, row) => total + (row.event === 'reading_time' ? row.value : 0),
        0,
      );
    const before = await read();
    const title = `Private reader ${Date.now()}`;
    const collection = await learner.request.post(`${ADMIN_API}/api/collections`, {
      data: { title, language: 'af' },
    });
    expect(collection.ok()).toBeTruthy();
    const { id } = (await collection.json()) as { id: string };

    try {
      const lessonsUrl = `${ADMIN_API}/api/collections/${id}/lessons`;
      const created = await learner.request.post(lessonsUrl, {
        data: { title, textContent: 'Een klein verhaal oor lees.' },
      });
      expect(created.ok()).toBeTruthy();
      const [lesson] = (await (await learner.request.get(lessonsUrl)).json()) as Array<{
        id: string;
      }>;
      await learner.setViewportSize({ width: 1280, height: 800 });
      // Install before mounting the reader so it binds to the test clock.
      await learner.clock.install();
      await learner.goto(`/read/${lesson.id}`);
      const onLesson = (url: URL) => url.pathname === `/read/${lesson.id}`;
      const article = learner.locator('article');
      await expect(learner).toHaveURL(onLesson);
      await expect(article).toContainText('Een klein verhaal');
      expect(
        await article.evaluate((element) => {
          const container = element.closest('.overflow-auto');
          if (!container) throw new Error('Reader scroll container not found');
          return element.getBoundingClientRect().bottom <= container.getBoundingClientRect().bottom;
        }),
      ).toBe(true);
      await expect
        .poll(async () => count(await read(), 'reading_opened'))
        .toBe(count(before, 'reading_opened') + 1);
      const readingWindow = 60_000 + TICK_MS;
      await learner.clock.runFor(readingWindow);
      await expect(learner).toHaveURL(onLesson);
      expect(count(await read(), 'reading_started')).toBe(count(before, 'reading_started'));
      expect(count(await read(), 'reading_completed')).toBe(count(before, 'reading_completed'));

      await article.click({ position: { x: 8, y: 8 } });
      await learner.clock.runFor(readingWindow);
      await expect
        .poll(async () => count(await read(), 'reading_completed'))
        .toBe(count(before, 'reading_completed') + 1);
      const after = await read();
      expect(count(after, 'reading_started')).toBe(count(before, 'reading_started') + 1);
      await expect
        .poll(async () => minutes(await read()))
        .toBeGreaterThanOrEqual(minutes(before) + 1);
      expect(JSON.stringify(after)).not.toContain(title);
      expect(JSON.stringify(after)).not.toContain(lesson.id);
    } finally {
      await learner.request.delete(`${ADMIN_API}/api/collections/${id}`);
      await learner.context().close();
      await operator.context().close();
    }
  });

  test('the product email switch turns lifecycle mail off and on, audit-logged', async ({
    browser,
  }) => {
    const operator = await signIn(browser, ADMIN_EMAIL);
    const off = await operator.request.put(`${ADMIN_API}/api/admin/email-switch`, {
      data: { enabled: false },
    });
    expect(await off.json()).toEqual({ enabled: false, source: 'admin' });

    operator.on('dialog', (dialog) => dialog.accept());
    await operator.goto('/admin');
    const card = operator.getByTestId('email-switch');
    await expect(card).toContainText('Product emails: off');
    await card.getByTestId('email-switch-toggle').click();
    await expect(card).toContainText('Product emails: on');

    const audit = await operator.request.get(`${ADMIN_API}/api/admin/audit`);
    expect(JSON.stringify(await audit.json())).toContain('product_emails');

    const bad = await operator.request.put(`${ADMIN_API}/api/admin/email-switch`, {
      data: { enabled: 'yes' },
    });
    expect(bad.status()).toBe(400);
  });
});
