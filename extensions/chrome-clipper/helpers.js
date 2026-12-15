export function serverUrl(value) {
  const url = new URL(value);
  if (
    url.username ||
    url.password ||
    (url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)))
  )
    throw new Error('Use HTTPS or localhost');
  return url.origin;
}
export function clipPayload(page, title, language, selected) {
  if (!/^https?:\/\//.test(page.url)) throw new Error('Open an HTTP or HTTPS article first');
  const payload = {
    url: page.url,
    title,
    language,
    save: true,
    ...(selected ? { selectedText: page.selectedText } : { html: page.html }),
  };
  if (new TextEncoder().encode(JSON.stringify(payload)).length > 8 * 1024 * 1024)
    throw new Error('Page too large. Try Selected Text.');
  return payload;
}
