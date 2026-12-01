import { expect, it } from 'vitest';
import { redactNativeSecrets } from './native-redaction';
it('removes callback queries, tokens, proof headers and refresh bodies from telemetry', () => {
  const event = {
    request: {
      url: 'https://readfox.app/api/native-media/audio?ticket=secret&code=code',
      headers: {
        'X-Readfox-Auth-Verifier': 'verifier',
        Authorization: 'Bearer ' + 'rfna_' + 'a'.repeat(64),
      },
      data: { refreshToken: 'rfnr_' + 'b'.repeat(64) },
    },
    breadcrumbs: [{ data: { url: 'readfox://auth-complete?code=private&state=state' } }],
  };
  const output = JSON.stringify(redactNativeSecrets(event));
  expect(output).not.toContain('secret');
  expect(output).not.toContain('private');
  expect(output).not.toContain('verifier"');
  expect(output).not.toContain('rfna_');
  expect(output).not.toContain('rfnr_');
});

it('keeps API-image and browser redaction rules in step', async () => {
  const { readFileSync } = await import('node:fs');
  const browser = readFileSync('src/lib/native-redaction.ts', 'utf8')
    .split('\n')
    .slice(1)
    .join('\n');
  const api = readFileSync('api/src/lib/native-redaction.ts', 'utf8')
    .split('\n')
    .slice(1)
    .join('\n');
  expect(api).toBe(browser);
});
