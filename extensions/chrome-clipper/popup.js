import { serverUrl, clipPayload } from './helpers.js';
const $ = (id) => document.getElementById(id);
let page, savedServer, readUrl;
$('login').onclick = () => chrome.tabs.create({ url: savedServer + '/login' });
$('open').onclick = () => chrome.tabs.create({ url: savedServer + readUrl });
try {
  const settings = await chrome.storage.sync.get(['server', 'language']);
  $('server').value = settings.server || 'https://readfox.app';
  $('language').value = settings.language || 'en';
  $('token').value = (await chrome.storage.local.get('token')).token || '';
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const [result] = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: () => ({
      url: location.href,
      title: document.title,
      selectedText: window.getSelection().toString(),
      html: document.documentElement.outerHTML,
    }),
  });
  page = result.result;
  $('title').value = page.title;
  $('modeLabel').hidden = !page.selectedText.trim();
  $('save').disabled = false;
} catch (error) {
  $('status').textContent = error.message;
}
$('save').onclick = async () => {
  $('save').disabled = true;
  $('login').hidden = true;
  $('open').hidden = true;
  try {
    savedServer = serverUrl($('server').value);
    const granted = await chrome.permissions.request({ origins: [savedServer + '/*'] });
    if (!granted) throw new Error('Server permission was not granted');
    const token = $('token').value.trim();
    await chrome.storage.sync.set({ server: savedServer, language: $('language').value });
    await chrome.storage.local.set({ token });
    $('status').textContent = 'Saving…';
    const response = await fetch(savedServer + '/api/extract-url/clip', {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        'X-Readfox-Clipper': '1',
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
      },
      body: JSON.stringify(
        clipPayload(page, $('title').value, $('language').value, $('mode').value === 'selected'),
      ),
      signal: AbortSignal.timeout(60000),
    });
    if (response.status === 401) {
      $('login').hidden = false;
      throw new Error(
        'Sign in to Readfox, then try again. If cookies are blocked, add a personal access token in Server settings.',
      );
    }
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Could not save this article');
    readUrl = '/read/' + encodeURIComponent(result.lessonId);
    $('status').textContent = `Saved privately · ${result.wordCount} words`;
    $('open').hidden = false;
  } catch (error) {
    $('status').textContent = error.message;
  } finally {
    $('save').disabled = false;
  }
};
