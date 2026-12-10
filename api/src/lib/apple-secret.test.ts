import { describe, expect, test, spyOn } from 'bun:test';
import { createPublicKey, generateKeyPairSync, verify } from 'node:crypto';
import { appleFromEnv, generateAppleClientSecret } from './apple-secret';

describe('apple-secret', () => {
  test('generates a valid ES256 client-secret JWT and normalizes escaped newlines', () => {
    const { privateKey, publicKey } = generateKeyPairSync('ec', {
      namedCurve: 'P-256',
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    });

    const singleLinePem = privateKey.replace(/\n/g, '\\n');
    const now = 1_700_000_000;
    const jwt = generateAppleClientSecret({
      teamId: 'TEAM123456',
      keyId: 'KEY1234567',
      clientId: 'app.readfox.web',
      privateKeyPem: singleLinePem,
      nowSeconds: now,
    });

    const parts = jwt.split('.');
    expect(parts).toHaveLength(3);
    const [encodedHeader, encodedPayload, encodedSig] = parts;

    const header = JSON.parse(Buffer.from(encodedHeader, 'base64url').toString('utf8'));
    const payload = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8'));

    expect(header).toEqual({ alg: 'ES256', kid: 'KEY1234567', typ: 'JWT' });
    expect(payload).toEqual({
      iss: 'TEAM123456',
      iat: now,
      exp: now + 180 * 24 * 60 * 60,
      aud: 'https://appleid.apple.com',
      sub: 'app.readfox.web',
    });

    const ok = verify(
      'sha256',
      Buffer.from(`${encodedHeader}.${encodedPayload}`, 'utf8'),
      { key: createPublicKey(publicKey), dsaEncoding: 'ieee-p1363' },
      Buffer.from(encodedSig, 'base64url'),
    );
    expect(ok).toBe(true);
  });

  test('appleFromEnv returns undefined when unset and warns when partial', () => {
    expect(appleFromEnv({})).toBeUndefined();

    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(appleFromEnv({ APPLE_CLIENT_ID: 'app.readfox.web' })).toBeUndefined();
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });

  test('appleFromEnv accepts static secret or dynamic keypair env vars', () => {
    expect(
      appleFromEnv({
        APPLE_CLIENT_ID: 'app.readfox.web',
        APPLE_CLIENT_SECRET: 'static-secret',
        APPLE_APP_BUNDLE_ID: 'app.readfox.custom',
      }),
    ).toEqual({
      clientId: 'app.readfox.web',
      clientSecret: 'static-secret',
      appBundleIdentifier: 'app.readfox.custom',
    });

    const { privateKey } = generateKeyPairSync('ec', {
      namedCurve: 'P-256',
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    });
    const config = appleFromEnv({
      APPLE_CLIENT_ID: 'app.readfox.web',
      APPLE_TEAM_ID: 'TEAM123456',
      APPLE_KEY_ID: 'KEY1234567',
      APPLE_PRIVATE_KEY: privateKey,
    });
    expect(config?.clientId).toBe('app.readfox.web');
    expect(config?.appBundleIdentifier).toBe('app.readfox.ios');
    expect(config?.clientSecret.split('.')).toHaveLength(3);
  });
});
