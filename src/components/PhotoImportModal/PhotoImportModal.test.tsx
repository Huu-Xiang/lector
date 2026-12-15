import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import PhotoImportModal from './index';
import PhotoPageViewer from '@/components/PhotoPageViewer';
const state = vi.hoisted(() => ({ access: null as boolean | null, count: 0 }));
vi.mock('react', async (importOriginal) => {
  const original = await importOriginal<typeof import('react')>();
  return {
    ...original,
    useState: (value: unknown) => original.useState(state.count++ === 0 ? state.access : value),
  };
});
beforeEach(() => {
  state.access = null;
  state.count = 0;
});
vi.mock('next-intl', () => ({ useTranslations: () => (key: string) => key }));
vi.mock('@/lib/data-layer', () => ({
  getActiveLanguage: () => 'en',
  createStandaloneLesson: vi.fn(),
}));
vi.mock('@/components/ui/dialog', () => ({
  Dialog: ({ children }: { children: React.ReactNode }) => children,
  DialogContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DialogTitle: ({ children }: { children: React.ReactNode }) => <h2>{children}</h2>,
  DialogClose: ({ children }: { children: React.ReactNode }) => <button>{children}</button>,
}));
it('starts with a server access check and a labelled dialog', () => {
  const html = renderToStaticMarkup(
    <PhotoImportModal isOpen onClose={vi.fn()} onImported={vi.fn()} />,
  );
  expect(html).toContain('<h2>title</h2>');
  expect(html).toContain('loading');
  expect(html).not.toContain('type="file"');
});
it('shows original-page action only for valid photo metadata', () => {
  expect(renderToStaticMarkup(<PhotoPageViewer sourceMeta="bad" />)).toBe('');
  const sourceMeta = JSON.stringify({
    kind: 'photo-ocr',
    originalPages: [
      { page: 1, url: '/api/import/photo-assets/11111111-1111-4111-8111-111111111111.png' },
    ],
  });
  expect(renderToStaticMarkup(<PhotoPageViewer sourceMeta={sourceMeta} />)).toContain(
    'original-page-button',
  );
});

it('shows the upgrade card without upload controls for disallowed accounts', () => {
  state.access = false;
  const html = renderToStaticMarkup(
    <PhotoImportModal isOpen onClose={vi.fn()} onImported={vi.fn()} />,
  );
  expect(html).toContain('proDescription');
  expect(html).toContain('href="/pricing"');
  expect(html).not.toContain('type="file"');
});
it('offers camera capture and multiple photo selection for allowed accounts', () => {
  state.access = true;
  const html = renderToStaticMarkup(
    <PhotoImportModal isOpen onClose={vi.fn()} onImported={vi.fn()} />,
  );
  expect(html).toContain('capture="environment"');
  expect(html).toContain('multiple=""');
  expect(html).toContain('copyright');
});
