import { test } from 'node:test';
import assert from 'node:assert/strict';
import { serverUrl, clipPayload } from './helpers.js';
test('server validation', () => {
  assert.equal(serverUrl('https://readfox.app/path'), 'https://readfox.app');
  assert.equal(serverUrl('http://localhost:3457'), 'http://localhost:3457');
  for (const url of ['http://evil.com', 'javascript:alert(1)', 'https://user:pass@example.com'])
    assert.throws(() => serverUrl(url));
});
test('selection excludes full rendered HTML', () => {
  const page = { url: 'https://example.com', html: '<p>private</p>', selectedText: 'chosen' };
  const payload = clipPayload(page, 'Title', 'en', true);
  assert.equal(payload.selectedText, 'chosen');
  assert.equal(payload.html, undefined);
  assert.equal(clipPayload(page, 'Title', 'en', false).html, page.html);
  assert.throws(() => clipPayload({ ...page, url: 'chrome://settings' }, '', 'en', false));
});
