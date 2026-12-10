import { createPrivateKey, sign } from 'node:crypto';

const APPLE_AUDIENCE = 'https://appleid.apple.com';
const DEFAULT_MAX_AGE_SECONDS = 180 * 24 * 60 * 60;

export interface AppleClientSecretInput {
  teamId: string;
  keyId: string;
  clientId: string;
  privateKeyPem: string;
  nowSeconds?: number;
}

export interface AppleAuthConfig {
  clientId: string;
  clientSecret: string;
  appBundleIdentifier?: string;
}

function base64Url(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url');
}

/**
 * Generates an ES256 client-secret JWT for Sign in with Apple.
 * Normalizes escaped `\n` sequences so single-line `.env` secrets work cleanly.
 */
export function generateAppleClientSecret({
  teamId,
  keyId,
  clientId,
  privateKeyPem,
  nowSeconds = Math.floor(Date.now() / 1000),
}: AppleClientSecretInput): string {
  const normalizedKey = privateKeyPem.replace(/\\n/g, '\n').trim();
  const header = base64Url(JSON.stringify({ alg: 'ES256', kid: keyId, typ: 'JWT' }));
  const payload = base64Url(
    JSON.stringify({
      iss: teamId,
      iat: nowSeconds,
      exp: nowSeconds + DEFAULT_MAX_AGE_SECONDS,
      aud: APPLE_AUDIENCE,
      sub: clientId,
    }),
  );
  const signingInput = `${header}.${payload}`;
  const key = createPrivateKey(normalizedKey);
  const signature = sign('sha256', Buffer.from(signingInput, 'utf8'), {
    key,
    dsaEncoding: 'ieee-p1363',
  });
  return `${signingInput}.${base64Url(signature)}`;
}

/**
 * Reads Sign in with Apple configuration from environment variables.
 * Accepts either a pre-signed `APPLE_CLIENT_SECRET` or `APPLE_TEAM_ID` +
 * `APPLE_KEY_ID` + `APPLE_PRIVATE_KEY` to mint one dynamically.
 */
export function appleFromEnv(env: NodeJS.ProcessEnv = process.env): AppleAuthConfig | undefined {
  const clientId = env.APPLE_CLIENT_ID?.trim();
  const staticSecret = env.APPLE_CLIENT_SECRET?.trim();
  const teamId = env.APPLE_TEAM_ID?.trim();
  const keyId = env.APPLE_KEY_ID?.trim();
  const privateKeyPem = env.APPLE_PRIVATE_KEY?.trim();
  const appBundleIdentifier = env.APPLE_APP_BUNDLE_ID?.trim() || 'app.readfox.ios';

  const anySet = Boolean(clientId || staticSecret || teamId || keyId || privateKeyPem);
  if (!anySet) return undefined;

  if (!clientId) {
    console.warn(
      '[accounts] Apple env is partially set — missing APPLE_CLIENT_ID; Apple stays off',
    );
    return undefined;
  }

  if (staticSecret) {
    return { clientId, clientSecret: staticSecret, appBundleIdentifier };
  }

  if (!teamId || !keyId || !privateKeyPem) {
    console.warn(
      '[accounts] Apple env is partially set — need APPLE_CLIENT_SECRET or APPLE_TEAM_ID + APPLE_KEY_ID + APPLE_PRIVATE_KEY; Apple stays off',
    );
    return undefined;
  }

  return {
    clientId,
    clientSecret: generateAppleClientSecret({ teamId, keyId, clientId, privateKeyPem }),
    appBundleIdentifier,
  };
}
