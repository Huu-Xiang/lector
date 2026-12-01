import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { LOCAL_ROUTES } from '../../src/lib/app-routes';
const root = path.resolve(import.meta.dirname, '..');
const out = path.join(root, 'www');
function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = path.join(dir, name);
    return statSync(p).isDirectory() ? files(p) : [p];
  });
}
describe('isolated export source contract', () => {
  it('preserves web standalone and never stages the web app directory', () => {
    expect(readFileSync(path.join(root, '../next.config.ts'), 'utf8')).toContain(
      "output: 'standalone'",
    );
    const build = readFileSync(path.join(root, '../scripts/build-ios.mjs'), 'utf8');
    expect(build).not.toContain("cp(path.join(root, 'src/app')");
  });
  it('bundles six local catalogs with no server locale API', () => {
    const provider = readFileSync(path.join(root, 'web/NativeIntlProvider.tsx'), 'utf8');
    for (const locale of ['en', 'zh-CN', 'zh-TW', 'ja', 'ko', 'ru'])
      expect(provider).toContain(`messages/${locale}.json`);
    for (const file of files(path.join(root, 'web')).filter((p) => p.endsWith('.tsx')))
      expect(readFileSync(file, 'utf8')).not.toMatch(/next-intl\/server|next\/headers/);
  });
});
describe.skipIf(!existsSync(out))('built iOS artifact', () => {
  it('contains every finite HTML and RSC route, no remote server fallback', () => {
    const manifest = JSON.parse(readFileSync(path.join(out, 'bundle-manifest.json'), 'utf8'));
    expect(manifest.routes.sort()).toEqual([...LOCAL_ROUTES].sort());
    for (const route of LOCAL_ROUTES) {
      expect(existsSync(path.join(out, route, 'index.html'))).toBe(true);
      expect(existsSync(path.join(out, route, 'index.txt'))).toBe(true);
    }
    expect(files(out).some((p) => p.endsWith('.map') || p.endsWith('launcher.js'))).toBe(false);
  });
  it('preserves every cover and stages fonts, offline entry, public starters and all banks', () => {
    const covers = files(path.join(root, '../public/library-covers'));
    for (const cover of covers)
      expect(
        statSync(
          path.join(
            out,
            'library-covers',
            path.relative(path.join(root, '../public/library-covers'), cover),
          ),
        ).size,
      ).toBe(statSync(cover).size);
    expect(files(path.join(out, 'fonts')).some((p) => p.endsWith('.woff2'))).toBe(true);
    expect(readFileSync(path.join(out, '__env.js'), 'utf8')).toContain(
      '"API_URL":"https://readfox.app"',
    );
    expect(readFileSync(path.join(out, 'offline.html'), 'utf8')).toContain('/__env.js');
    const starters = JSON.parse(readFileSync(path.join(out, 'native-data/starters.json'), 'utf8'));
    expect(starters).toHaveLength(2);
    expect(starters[0].source.license).toContain('Public domain');
    for (const bank of ['en', 'en-ru', 'fr', 'es'])
      expect(
        JSON.parse(readFileSync(path.join(out, `native-data/${bank}-words.json`), 'utf8')).bands
          .length,
      ).toBeGreaterThan(0);
  });
});
