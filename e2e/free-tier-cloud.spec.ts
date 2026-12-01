import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'fs';
import path from 'path';

const FREE_API = `http://localhost:${process.env.E2E_FREE_API_PORT || '3473'}`;
const EMAILS = path.join(__dirname, '..', 'tmp', 'e2e-free-data', 'emails.jsonl');
const EMAIL = `free+${Date.now()}@e2e.test`;
const PASSWORD = 'free-tier-password-123';

test.skip(!!process.env.E2E_EXTERNAL_SERVER, 'no Free billing API in the external-server run');

async function configureFreeEnv(page: Page) {
  await page.route('**/__env.js', (route) =>
    route.fulfill({
      contentType: 'application/javascript',
      body: `window.__ENV__ = ${JSON.stringify({ API_URL: FREE_API, LECTOR_MODE: 'cloud' })};`,
    }),
  );
}

async function lastVerifyLink(address: string): Promise<string> {
  for (let attempt = 0; attempt < 40; attempt++) {
    let contents = '';
    try {
      contents = readFileSync(EMAILS, 'utf8');
    } catch {
      // The file outbox is created on first delivery.
    }
    const mail = contents
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { to: string; subject: string; text: string })
      .reverse()
      .find((item) => item.to === address && /verify/i.test(item.subject));
    const url = mail?.text.match(/https?:\/\/\S+/)?.[0];
    if (url) return url;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`no verification email to ${address}`);
}

async function signIn(page: Page) {
  await configureFreeEnv(page);
  await page.goto('/login');
  await page.getByTestId('login-email').fill(EMAIL);
  await page.getByTestId('login-password').fill(PASSWORD);
  await page.getByTestId('login-submit').click();
  await page.waitForURL((url) => url.pathname === '/');
}

test.describe.serial('Free cloud learning loop', () => {
  test('a verified no-card account reaches setup and the app', async ({ page }) => {
    await configureFreeEnv(page);
    await page.goto('/register');
    await page.getByTestId('register-name').fill('Free Reader');
    await page.getByTestId('register-email').fill(EMAIL);
    await page.getByTestId('register-password').fill(PASSWORD);
    await page.getByTestId('register-confirm-password').fill(PASSWORD);
    await page.getByTestId('register-submit').click();
    await expect(page.getByTestId('register-check-email')).toBeVisible();

    await page.goto(await lastVerifyLink(EMAIL));
    await expect(page).toHaveURL(/\/setup/, { timeout: 15_000 });
    expect(page.url()).not.toContain('/subscribe');

    await page.getByTestId('setup-language-show-all').click();

    await page.getByTestId('setup-language-af').click();
    await page.getByTestId('skip-guided-onboarding').click();
    await page.waitForURL((url) => url.pathname === '/');
    await expect(page.getByTestId('account-name')).toHaveAttribute('data-email', EMAIL);
  });

  test('Free has app access, bounded AI, browser audio, and portable data', async ({ page }) => {
    await signIn(page);

    const billing = await page.request.get(`${FREE_API}/api/billing/status`);
    expect(billing.status()).toBe(200);
    expect(await billing.json()).toMatchObject({
      enforced: true,
      accessAllowed: true,
      subscriptionActive: false,
      freeTierEnabled: true,
    });

    const entitlements = await page.request.get(`${FREE_API}/api/billing/entitlements`);
    expect(entitlements.status()).toBe(200);
    expect(await entitlements.json()).toMatchObject({
      plan: 'free',
      byok: false,
      limits: {
        wordGlossesPerMonth: 1000,
        phraseTranslationsPerDay: 10,
        contextTranslationsPerDay: 10,
        ttsCharsPerMonth: 0,
      },
    });

    expect((await page.request.get(`${FREE_API}/api/collections`)).status()).toBe(200);
    expect((await page.request.get(`${FREE_API}/api/data`)).status()).toBe(200);
  });

  test('Settings presents BYOK and paid managed voice as distinct escape hatches', async ({
    page,
  }) => {
    await signIn(page);
    await page.route(`${FREE_API}/api/tts`, () => {
      throw new Error('Free voice playback must stay in the browser');
    });
    await page.goto('/settings');

    const plan = page.getByTestId('cloud-plan-settings');
    await expect(plan.getByText('Free is active for this account.')).toBeVisible();
    await expect(plan.getByText(/starter and imported texts/i)).toBeVisible();
    await expect(plan.getByText(/Monthly AI allowance/i)).toBeVisible();

    const byok = page.locator('#byok');
    await expect(byok.getByText(/Free includes a small monthly AI allowance/i)).toBeVisible();
    await expect(byok.getByLabel('OpenRouter API key')).toBeVisible();

    const tts = page.getByTestId('tts-settings');
    await expect(tts.getByText('Browser voice · Free')).toBeVisible();
    await expect(tts.getByRole('button', { name: 'Managed voice' })).toBeDisabled();
    await expect(tts.getByRole('link', { name: 'See plans' })).toBeVisible();
    await tts.getByRole('button', { name: 'Test Voice' }).click();
    await page.waitForTimeout(100);
  });

  test('the plan screen describes the complete bounded Free loop', async ({ page }) => {
    await signIn(page);
    await page.goto('/subscribe');

    const free = page.getByTestId('subscribe-tier-free');
    await expect(free).toBeVisible();
    await expect(
      free.getByText(/Unlimited dictionary lookups \+ 300 AI word fallbacks\/month/i),
    ).toBeVisible();
    await expect(
      free.getByText(/50 phrase translations & deep AI explanations\/month/i),
    ).toBeVisible();
    await expect(free.getByText(/Up to 10 collections/i)).toBeVisible();
    await expect(free.getByText(/Export your learner data/i)).toBeVisible();

    await page.getByTestId('subscribe-continue-free').click();
    await page.waitForURL((url) => url.pathname === '/');
  });

  test('a compact upgrade link shows for Free accounts only', async ({ page }) => {
    await signIn(page);
    const link = page.locator('[data-testid="upgrade-link"]:visible');
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute('href', '/subscribe');

    await page.route('**/api/billing/entitlements', async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...(await response.json()), plan: 'cloud' } });
    });
    const entitlementsLoaded = page.waitForResponse('**/api/billing/entitlements');
    await page.reload();
    await entitlementsLoaded;
    await expect(page.getByTestId('upgrade-link')).toHaveCount(0);
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });

  test('the sidebar opens Feedback and a message is emailed with a reply address', async ({
    page,
  }) => {
    await signIn(page);
    const tip = page.getByTestId('ai-quota-tip-dismiss');
    await tip.click({ timeout: 5000 }).catch(() => {});
    await page.getByTestId('feedback-nav-link').click();
    await expect(page).toHaveURL(/\/feedback$/);
    await expect(page.getByTestId('feedback-wechat')).not.toHaveAttribute('open', '');

    const note = `Feedback e2e ${Date.now()}`;
    await page.getByTestId('feedback-message').fill(note);
    await page.getByTestId('feedback-file').setInputFiles({
      name: 'shot.png',
      mimeType: 'image/png',
      buffer: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
        'base64',
      ),
    });
    await expect(page.getByTestId('feedback-images').locator('img')).toHaveCount(1);
    await page.getByTestId('feedback-send').click();
    await expect(page.getByTestId('feedback-success')).toBeVisible();

    let mail: { to: string; replyTo?: string; text: string; attachments?: unknown[] } | undefined;
    for (let attempt = 0; attempt < 40 && !mail; attempt++) {
      try {
        mail = readFileSync(EMAILS, 'utf8')
          .trim()
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line) as NonNullable<typeof mail>)
          .find((item) => item.text.includes(note));
      } catch {
        // The file outbox is created on first delivery.
      }
      if (!mail) await new Promise((resolve) => setTimeout(resolve, 250));
    }
    expect(mail?.to).toBe('owner@e2e.test');
    expect(mail?.replyTo).toBe(EMAIL);
    expect(mail?.attachments).toHaveLength(1);
  });
});
