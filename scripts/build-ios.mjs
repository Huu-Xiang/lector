import { cp, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ios = path.join(root, 'ios-app');
const project = path.join(ios, '.build');
const routes = {
  '/': '(index)',
  '/discover': 'discover',
  '/me': 'me',
  '/stats': 'stats',
  '/vocab': 'vocab',
  '/practice': 'practice',
  '/journal': 'journal',
  '/settings': 'settings',
  '/feedback': 'feedback',
  '/share': 'share',
  '/setup': 'setup',
  '/claim-book': 'claim-book',
};
const adapters = {
  '/welcome': 'StartupSurface',
  '/recovery': 'StartupSurface',
  '/starter': 'StarterPage',
  '/vocab-test': 'VocabPage',
};
const auth = {
  '/login': 'login',
  '/register': 'register',
  '/reset-password': 'reset',
  '/two-factor': 'mfa',
};
async function put(file, content) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content);
}
function run(command, args) {
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, LECTOR_IOS_BUNDLE: '1' },
  });
  if (result.status !== 0) throw new Error(`${command} failed (${result.status})`);
}
async function files(dir) {
  const result = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const name = path.join(dir, entry.name);
    if (entry.isDirectory()) result.push(...(await files(name)));
    else result.push(name);
  }
  return result;
}
async function main() {
  run(process.execPath, ['scripts/merge-messages.mjs', '--check']);
  await rm(project, { recursive: true, force: true });
  await mkdir(project, { recursive: true });
  await cp(path.join(ios, 'web'), path.join(project, 'web'), {
    recursive: true,
    filter: (source) => path.basename(source) !== 'fonts',
  });
  // Adapters keep their imports relative to the repository, not the generated directory.
  for (const file of await files(path.join(project, 'web'))) {
    if (/\.(tsx?|css)$/.test(file)) {
      const original = await readFile(file, 'utf8');
      await writeFile(
        file,
        original
          .replaceAll('../../messages/', '../../../messages/')
          .replaceAll('../../src/', '../../../src/'),
      );
    }
  }
  await cp(path.join(ios, 'next.ios.config.ts'), path.join(project, 'next.config.ts'));
  await cp(path.join(root, 'postcss.config.mjs'), path.join(project, 'postcss.config.mjs'));
  await put(
    path.join(project, 'package.json'),
    JSON.stringify({ name: 'readfox-ios-export', private: true, version: '1.0.0' }),
  );
  const tsconfig = JSON.parse(await readFile(path.join(root, 'tsconfig.json'), 'utf8'));
  tsconfig.compilerOptions.paths = { '@/*': ['../../src/*'] };
  tsconfig.include = [
    'next-env.d.ts',
    'app/**/*.tsx',
    'web/**/*.ts',
    'web/**/*.tsx',
    '.next/types/**/*.ts',
  ];
  tsconfig.exclude = ['node_modules'];
  await put(path.join(project, 'tsconfig.json'), JSON.stringify(tsconfig, null, 2));
  await put(
    path.join(project, 'app/layout.tsx'),
    "export { default, viewport } from '../web/RootLayout';\n",
  );
  for (const [route, source] of Object.entries(routes)) {
    await put(
      path.join(project, 'app', route, 'page.tsx'),
      `'use client';\nimport dynamic from 'next/dynamic';\nconst Page = dynamic(() => import('@/app/(app)/${source}/page'), { ssr: false });\nexport default function Adapter() { return <Page/>; }\n`,
    );
  }
  for (const [route, source] of Object.entries(adapters)) {
    await put(
      path.join(project, 'app', route, 'page.tsx'),
      `export { default } from '../../web/${source}';\n`,
    );
  }
  for (const [route, intent] of Object.entries(auth)) {
    await put(
      path.join(project, 'app', route, 'page.tsx'),
      `import Entry from '@/components/NativeAccountEntry';\nexport default function Page() { return <Entry intent="${intent}"/>; }\n`,
    );
  }
  for (const kind of ['read', 'collection']) {
    await put(
      path.join(project, 'app', kind, 'view/page.tsx'),
      `import Page from '../../../web/ParamPage';\nexport default function Adapter() { return <Page kind="${kind}"/>; }\n`,
    );
  }
  await put(
    path.join(project, 'app/vocab-test/history/page.tsx'),
    "export { default } from '../../../web/HistoryPage';\n",
  );
  const inventory = (await files(path.join(root, 'src/app/(app)'))).filter((file) =>
    file.endsWith('/page.tsx'),
  );
  for (const file of inventory) {
    const semantic =
      '/' +
      path
        .relative(path.join(root, 'src/app/(app)'), file)
        .replace(/\/page\.tsx$/, '')
        .replace(/^\(index\)$/, '');
    if (
      !(semantic in routes) &&
      !['/collection/[id]', '/read/[bookId]'].includes(semantic) &&
      !semantic.startsWith('/admin')
    )
      throw new Error('Declare iOS route treatment: ' + semantic);
  }
  const publicDir = path.join(project, 'public');
  for (const asset of ['library-covers', 'logo.png', 'icons'])
    await cp(path.join(root, 'public', asset), path.join(publicDir, asset), { recursive: true });
  const coverSources = {};
  for (const language of await readdir(path.join(root, 'public/library-covers'))) {
    const source = path.join(root, 'languages', language, 'content/library/covers.json');
    coverSources[language] = JSON.parse(await readFile(source, 'utf8'));
  }
  await put(path.join(publicDir, 'cover-sources.json'), JSON.stringify(coverSources));
  for (const asset of ['offline.html', 'offline-reader.js', 'logic.js', 'strings.js'])
    await cp(path.join(ios, 'launcher', asset), path.join(publicDir, asset));
  await put(
    path.join(publicDir, '__env.js'),
    `window.__ENV__=${JSON.stringify({ API_URL: 'https://readfox.app', LECTOR_MODE: 'cloud', IOS_LOCAL_BUNDLE: '1', IOS_NATIVE_CONTRACT: '1', SETUP_READY_LANGUAGES: 'en,fr', CARD_PAYMENTS_PENDING: '1' })};\n`,
  );
  await cp(path.join(ios, 'web/fonts'), path.join(publicDir, 'fonts'), { recursive: true });
  await put(
    path.join(publicDir, 'offline.html'),
    (await readFile(path.join(publicDir, 'offline.html'), 'utf8')).replace(
      '<script src="logic.js">',
      '<script src="/__env.js"></script><script src="logic.js">',
    ),
  );
  const strings = {};
  for (const locale of ['en', 'zh-CN', 'zh-TW', 'ja', 'ko', 'ru']) {
    const catalog = JSON.parse(
      await readFile(path.join(root, 'messages', locale + '.json'), 'utf8'),
    );
    strings[locale] = {
      ...catalog.nativeBundle,
      title: catalog.nativeBundle.recoveryTitle,
      body: catalog.nativeBundle.recoveryBody,
    };
  }
  await put(
    path.join(publicDir, 'strings.js'),
    'window.READFOX_STRINGS=' + JSON.stringify(strings) + ';\n',
  );
  const dataScript = `import { loadVocabTestBooks, loadVocabTestData } from './src/lib/vocab-test-data.ts';
import { writeFileSync } from 'node:fs';
for (const bank of ['en','en-ru','fr','es']) {
const language = bank === 'en-ru' ? 'en' : bank;
const data = loadVocabTestData(bank === 'en-ru' ? 'ru' : undefined, language);
if (!data) throw new Error('Missing bank ' + bank);
writeFileSync(${JSON.stringify(path.join(publicDir, 'native-data'))}+'/'+bank+'.json', JSON.stringify({ data: { bands: data.bands.map(({from,to}) => ({from,to})), source: data.source, answerLanguage: data.answerLanguage }, books: loadVocabTestBooks(language) }));
writeFileSync(${JSON.stringify(path.join(publicDir, 'native-data'))}+'/'+bank+'-words.json', JSON.stringify(data));
}`;
  await mkdir(path.join(publicDir, 'native-data'), { recursive: true });
  const generator = path.join(root, '.ios-data-generator.ts');
  try {
    await writeFile(generator, dataScript);
    run('bun', ['run', generator]);
  } finally {
    await rm(generator, { force: true });
  }
  const starters = JSON.parse(await readFile(path.join(ios, 'web/starter-manifest.json'), 'utf8'));
  for (const starter of starters) {
    starter.id = `starter:${starter.language}:${starter.slug}`;
    starter.text = await readFile(
      path.join(root, 'languages', starter.language, 'content/library', starter.slug, starter.file),
      'utf8',
    );
  }
  await put(path.join(publicDir, 'native-data/starters.json'), JSON.stringify(starters));
  run(process.execPath, [
    path.join(root, 'node_modules/next/dist/bin/next'),
    'build',
    project,
    '--webpack',
  ]);
  const out = path.join(project, 'out');
  for (const html of (await files(out)).filter((file) => file.endsWith('.html'))) {
    const content = await readFile(html, 'utf8');
    await writeFile(html, content.replace(/<head>/, '<head><script src="/__env.js"></script>'));
  }
  const exported = [
    ...Object.keys(routes),
    ...Object.keys(adapters),
    ...Object.keys(auth),
    '/read/view',
    '/collection/view',
    '/vocab-test/history',
  ];
  for (const route of exported) {
    await stat(path.join(out, route, 'index.html'));
    await stat(path.join(out, route, 'index.txt'));
  }
  const entries = await files(out);
  if (entries.some((file) => /(?:\.map$|server\/|launcher\.js$)/.test(file)))
    throw new Error('Server/debug resource in export');
  const fontCSS = await readFile(path.join(out, 'fonts/fonts.css'), 'utf8');
  const fontPaths = Array.from(fontCSS.matchAll(/url\(['"]?(\/fonts\/[^'"\)]+)['"]?\)/g));
  if (!fontPaths.length) throw new Error('No bundled font references');
  for (const match of fontPaths) await stat(path.join(out, match[1]));
  const scripts = await Promise.all(
    entries
      .filter((file) => file.endsWith('.js') && file.includes('/_next/static/'))
      .map((file) => readFile(file, 'utf8')),
  );
  for (const locale of ['en', 'zh-CN', 'zh-TW', 'ja', 'ko', 'ru']) {
    const catalog = JSON.parse(
      await readFile(path.join(root, 'messages', locale + '.json'), 'utf8'),
    );
    const text = catalog.nativeBundle.readStarter;
    const escaped = Array.from(text)
      .map((char) =>
        char.charCodeAt(0) > 127 ? '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0') : char,
      )
      .join('');
    if (!scripts.some((script) => script.includes(text) || script.includes(escaped)))
      throw new Error('Missing local catalog chunk: ' + locale);
  }
  const bytes = (await Promise.all(entries.map((file) => stat(file)))).reduce(
    (sum, info) => sum + info.size,
    0,
  );
  if (bytes > 29_000_000) throw new Error('Web bundle exceeds the 29 MB packaging allowance');
  await put(
    path.join(out, 'bundle-manifest.json'),
    JSON.stringify(
      {
        version: 1,
        offlineVersion: 1,
        origin: 'capacitor://localhost',
        routes: exported,
        buildId: (await readFile(path.join(project, '.next/BUILD_ID'), 'utf8')).trim(),
        bytes,
      },
      null,
      2,
    ),
  );
  const staging = path.join(ios, '.www-staging');
  const previous = path.join(ios, '.www-previous');
  await rm(staging, { recursive: true, force: true });
  await cp(out, staging, { recursive: true });
  await rm(previous, { recursive: true, force: true });
  let moved = false;
  try {
    await rename(path.join(ios, 'www'), previous);
    moved = true;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  try {
    await rename(staging, path.join(ios, 'www'));
  } catch (error) {
    if (moved) await rename(previous, path.join(ios, 'www'));
    throw error;
  }
  await rm(previous, { recursive: true, force: true });
  console.log(
    `iOS static bundle: ${bytes} bytes, ${exported.length} routes (IPA size requires signed archive)`,
  );
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
