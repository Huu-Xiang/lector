import { test, expect } from '@playwright/test';
import { nativeAccount, nativeApi, installNativeTestBridge } from './native-local-harness';
test.skip(!!process.env.E2E_EXTERNAL_SERVER, 'requires isolated cloud API');
test('private imported image becomes a Blob and remains isolated across native accounts', async ({
  page,
  request,
}) => {
  const a = await nativeAccount();
  const b = await nativeAccount();
  const id = 'native-image-' + Date.now();
  const png =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
  const created = await request.post(nativeApi + '/api/collections', {
    headers: { Authorization: `Bearer ${a.accessToken}` },
    data: { id, title: 'Native image', language: 'en' },
  });
  expect(created.ok()).toBe(true);
  const lesson = await request.post(nativeApi + `/api/collections/${id}/lessons`, {
    headers: { Authorization: `Bearer ${a.accessToken}` },
    data: { title: 'Image', language: 'en', textContent: `![test](data:image/png;base64,${png})` },
  });
  expect(lesson.ok()).toBe(true);
  const { id: lessonId } = (await lesson.json()) as { id: string };
  const loaded = await request.get(nativeApi + `/api/lessons/${lessonId}?language=en`, {
    headers: { Authorization: `Bearer ${a.accessToken}` },
  });
  const data = (await loaded.json()) as { textContent: string };
  const asset = data.textContent.match(/\/api\/assets\/[^)\s]+/)?.[0];
  expect(asset).toBeTruthy();
  await installNativeTestBridge(page, a);
  const image = await page.evaluate(async (path) => {
    const response = await (window as unknown as { nativeTestFetch: typeof fetch }).nativeTestFetch(
      path!,
    );
    const url = URL.createObjectURL(await response.blob());
    const img = document.createElement('img');
    img.src = url;
    document.body.append(img);
    try {
      await img.decode();
      return {
        status: response.status,
        cache: response.headers.get('Cache-Control'),
        width: img.naturalWidth,
      };
    } finally {
      URL.revokeObjectURL(url);
      img.remove();
    }
  }, asset);
  expect(image).toEqual({ status: 200, cache: 'private, no-store', width: 1 });
  expect(
    (
      await request.get(nativeApi + asset, {
        headers: { Authorization: `Bearer ${b.accessToken}` },
      })
    ).status(),
  ).toBe(404);
  expect((await request.get(nativeApi + asset)).status()).toBe(401);
});

test('native lesson audio tickets support multiple seeks and reject later ranges after revoke', async ({
  request,
}) => {
  const device = await nativeAccount();
  const bytes = Buffer.alloc(2044);
  bytes.write('RIFF', 0);
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(8000, 24);
  bytes.writeUInt32LE(16000, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36);
  bytes.writeUInt32LE(bytes.length - 44, 40);
  const headers = { Authorization: `Bearer ${device.accessToken}` };
  const imported = await request.post(nativeApi + '/api/import/audio', {
    headers,
    multipart: {
      file: { name: 'native.wav', mimeType: 'audio/wav', buffer: bytes },
      language: 'en',
    },
  });
  expect(imported.ok()).toBe(true);
  const { lessonId } = (await imported.json()) as { lessonId: string };
  const issued = await request.post(nativeApi + '/api/native-media/ticket', {
    headers,
    data: { lessonId, language: 'en' },
  });
  expect(issued.status()).toBe(200);
  const { path } = (await issued.json()) as { path: string };
  for (const range of ['bytes=0-43', 'bytes=100-199', 'bytes=-20']) {
    const response = await request.get(nativeApi + path, { headers: { Range: range } });
    expect(response.status()).toBe(206);
    expect(response.headers()['accept-ranges']).toBe('bytes');
    expect(response.headers()['content-range']).toMatch(/^bytes /);
  }
  await request.post(nativeApi + '/api/native-session/revoke', {
    headers: { Origin: 'capacitor://localhost', 'x-readfox-auth-transport': 'device-v1' },
    data: { refreshToken: device.refreshToken },
  });
  expect(
    (await request.get(nativeApi + path, { headers: { Range: 'bytes=200-299' } })).status(),
  ).toBe(401);
});
