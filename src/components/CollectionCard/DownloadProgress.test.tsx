import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import DownloadProgress from './DownloadProgress';
import { IDLE_DOWNLOAD, type BookDownloadState } from '@/lib/offline/download-queue';

vi.mock('next-intl', () => ({ useTranslations: () => (key: string) => key }));
const render = (state: Partial<BookDownloadState>) =>
  renderToStaticMarkup(<DownloadProgress state={{ ...IDLE_DOWNLOAD, ...state }} />);

describe('Style B cover progress', () => {
  it.each(['idle', 'downloaded', 'removing'] as const)('keeps %s covers clean', (status) => {
    expect(render({ status })).toBe('');
  });
  it('shows a thin bottom-edge track while queued, starting at zero', () => {
    const markup = render({ status: 'queued' });
    expect(markup).toContain('absolute inset-x-0 bottom-0');
    expect(markup).toContain('h-[2.5px]');
    expect(markup).toContain('bg-primary/20');
    expect(markup).toContain('aria-valuenow="0"');
    expect(markup).toContain('width:0%');
  });
  it('advances left to right with accessible progress and reduced-motion support', () => {
    const markup = render({ status: 'downloading', done: 1, total: 4 });
    expect(markup).toContain('width:25%');
    expect(markup).toContain('aria-valuenow="25"');
    expect(markup).toContain('motion-reduce:transition-none');
  });
  it('waits for image storage before claiming 100 percent', () => {
    expect(render({ status: 'downloading', done: 4, total: 4 })).toContain('width:99%');
    expect(render({ status: 'downloading', done: 0, total: 0 })).toContain('width:0%');
  });
  it('holds a full bar then collapses and fades it, with no reduced-motion animation', () => {
    const markup = render({ status: 'downloaded', justFinished: true, done: 4, total: 4 });
    expect(markup).toContain('width:100%');
    expect(markup).toContain('book-download-finish_1.3s');
    expect(markup).toContain('motion-reduce:animate-none');
  });
});
