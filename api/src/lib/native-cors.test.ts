import { Hono } from 'hono';
import { describe, expect, test } from 'bun:test';
import { nativeCors } from './native-cors';
import { nativeRouteAllowed } from './native-route-policy';

describe('native CORS and route policy', () => {
  const app = new Hono();
  app.use('*', nativeCors(['https://readfox.app', 'http://localhost:3456']));
  app.get('/private', (c) => {
    c.header('Vary', 'Cookie, Authorization');
    return c.json({ error: 'Auth required' }, 401);
  });
  test('preflight ends before auth and exposes required response headers', async () => {
    const response = await app.request('/private', {
      method: 'OPTIONS',
      headers: {
        Origin: 'capacitor://localhost',
        'Access-Control-Request-Headers': 'authorization,range',
      },
    });
    expect(response.status).toBe(204);
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('capacitor://localhost');
    expect(response.headers.get('Access-Control-Allow-Headers')).toContain('Range');
  });
  test('error responses merge vary and browser cookies still work', async () => {
    for (const origin of [
      'capacitor://localhost',
      'https://readfox.app',
      'http://localhost:3456',
    ]) {
      const response = await app.request('/private', { headers: { Origin: origin } });
      expect(response.status).toBe(401);
      expect(response.headers.get('Vary')).toContain('Origin');
      expect(response.headers.get('Vary')).toContain('Cookie');
      expect(response.headers.get('Access-Control-Allow-Origin')).toBe(origin);
    }
  });
  test('opaque, suffix, arbitrary port and custom-scheme origins get no credential grant', async () => {
    for (const origin of [
      'null',
      'capacitor://localhost.evil',
      'capacitor://localhost:123',
      'ionic://localhost',
      'custom://localhost',
      'http://localhost:5432',
    ]) {
      const response = await app.request('/private', { headers: { Origin: origin } });
      expect(response.headers.has('Access-Control-Allow-Origin')).toBe(false);
      expect(response.headers.has('Access-Control-Allow-Credentials')).toBe(false);
    }
  });
  test('device policy allows app inventory and denies privileged/unmounted methods', () => {
    for (const [method, path] of [
      ['GET', '/api/bootstrap'],
      ['GET', '/api/assets/1'],
      ['POST', '/api/review/answer'],
      ['POST', '/api/native-media/ticket'],
    ])
      expect(nativeRouteAllowed(method, path)).toBe(true);
    for (const [method, path] of [
      ['GET', '/api/admin/users'],
      ['POST', '/api/tokens'],
      ['POST', '/api/auth/delete-user'],
      ['POST', '/api/billing/checkout'],
      ['DELETE', '/api/bootstrap'],
      ['GET', '/api/future'],
    ])
      expect(nativeRouteAllowed(method, path)).toBe(false);
  });
});
