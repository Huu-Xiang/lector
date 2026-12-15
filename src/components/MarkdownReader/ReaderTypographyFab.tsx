'use client';

import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { Popover } from '@base-ui/react/popover';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import type { LanguageConfig } from '@/lib/languages';
import {
  DEFAULT_PROSE_STYLE,
  PROSE_STYLE_CHOICES,
  READER_FONTS,
  resolveProseStyle,
  withGlobalProseStyle,
  withLanguageProseStyle,
  type ProseStyle,
  type ProseStyleOverride,
} from '@/lib/prose-style';
import { useProseStyleSettings } from '@/utils/hooks';
import { writeProseStyleSettings } from '@/utils/prose-style-storage';

export const TYPOGRAPHY_POSITION_KEY = 'lector-reader-typography-position';
type Position = { side: 'left' | 'right'; yRatio: number };
type Viewport = { width: number; height: number };
const INSET = 12;
const SIZE = 48;

export function parseTypographyPosition(value: unknown): Position {
  const p = value as Partial<Position> | null;
  return p &&
    (p.side === 'left' || p.side === 'right') &&
    typeof p.yRatio === 'number' &&
    Number.isFinite(p.yRatio)
    ? { side: p.side, yRatio: Math.max(0, Math.min(1, p.yRatio)) }
    : { side: 'right', yRatio: 0.45 };
}

export function typographyBounds(view: Viewport) {
  const left = Math.min(INSET, Math.max(0, view.width - SIZE));
  const top = Math.min(72, Math.max(INSET, view.height - SIZE - INSET));
  return {
    left,
    right: Math.max(left, view.width - SIZE - INSET),
    top,
    bottom: Math.max(top, view.height - SIZE - 160),
  };
}

export function typographyPoint(position: Position, view: Viewport) {
  const bounds = typographyBounds(view);
  return {
    x: bounds[position.side],
    y: bounds.top + (bounds.bottom - bounds.top) * position.yRatio,
  };
}

export default function ReaderTypographyFab({
  pack,
  onChange,
}: {
  pack: LanguageConfig;
  onChange?: (style: ProseStyle) => void;
}) {
  const t = useTranslations('reader.typography');
  const settings = useProseStyleSettings();
  const [scope, setScope] = useState<'global' | 'language'>('global');
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<Position>({ side: 'right', yRatio: 0.45 });
  const [view, setView] = useState<Viewport | null>(null);
  const [dragPoint, setDragPoint] = useState<{ x: number; y: number } | null>(null);
  const drag = useRef<{
    id: number;
    x: number;
    y: number;
    origin: { x: number; y: number };
    moved: boolean;
  } | null>(null);
  const suppressClick = useRef(false);
  const style =
    scope === 'global'
      ? { ...DEFAULT_PROSE_STYLE, ...settings.global }
      : resolveProseStyle(pack, settings);
  const override = scope === 'global' ? settings.global : (settings.byLanguage[pack.code] ?? {});

  useEffect(() => {
    try {
      setPosition(
        parseTypographyPosition(
          JSON.parse(localStorage.getItem(TYPOGRAPHY_POSITION_KEY) ?? 'null'),
        ),
      );
    } catch {}
    const resize = () => setView({ width: window.innerWidth, height: window.innerHeight });
    resize();
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);

  function update(patch: ProseStyleOverride, reset = false) {
    const nextOverride = reset ? {} : { ...override, ...patch };
    const next =
      scope === 'global'
        ? withGlobalProseStyle(settings, nextOverride)
        : withLanguageProseStyle(settings, pack.code, nextOverride);
    writeProseStyleSettings(next);
    onChange?.(resolveProseStyle(pack, next));
  }

  function start(event: PointerEvent<HTMLButtonElement>) {
    if (!view || !event.isPrimary || event.button !== 0) return;
    suppressClick.current = false;
    drag.current = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      origin: typographyPoint(position, view),
      moved: false,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function move(event: PointerEvent<HTMLButtonElement>) {
    const current = drag.current;
    if (!current || !view || current.id !== event.pointerId) return;
    const dx = event.clientX - current.x;
    const dy = event.clientY - current.y;
    current.moved ||= Math.hypot(dx, dy) > 6;
    if (!current.moved) return;
    suppressClick.current = true;
    setOpen(false);
    const bounds = typographyBounds(view);
    setDragPoint({
      x: Math.max(bounds.left, Math.min(bounds.right, current.origin.x + dx)),
      y: Math.max(bounds.top, Math.min(bounds.bottom, current.origin.y + dy)),
    });
  }

  function finish(event: PointerEvent<HTMLButtonElement>, cancelled = false) {
    const current = drag.current;
    if (!current || current.id !== event.pointerId) return;
    current.moved ||= Math.hypot(event.clientX - current.x, event.clientY - current.y) > 6;
    if (current.moved && view && !cancelled) {
      const bounds = typographyBounds(view);
      const x = current.origin.x + event.clientX - current.x;
      const y = Math.max(
        bounds.top,
        Math.min(bounds.bottom, current.origin.y + event.clientY - current.y),
      );
      const next: Position = {
        side: x + SIZE / 2 < view.width / 2 ? 'left' : 'right',
        yRatio: bounds.bottom === bounds.top ? 0 : (y - bounds.top) / (bounds.bottom - bounds.top),
      };
      setPosition(next);
      try {
        localStorage.setItem(TYPOGRAPHY_POSITION_KEY, JSON.stringify(next));
      } catch {}
    }
    suppressClick.current = current.moved || cancelled;
    drag.current = null;
    setDragPoint(null);
  }

  const fieldLabels = {
    fontFamily: t('fontFamily'),
    fontWeight: t('fontWeight'),
    paragraphSpacing: t('paragraphSpacing'),
    pageWidth: t('pageWidth'),
    textAlign: t('textAlign'),
    paperTheme: t('paperTheme'),
    lineHeight: t('lineHeight'),
  };

  function choices<
    K extends
      | 'fontFamily'
      | 'fontWeight'
      | 'paragraphSpacing'
      | 'pageWidth'
      | 'textAlign'
      | 'paperTheme'
      | 'lineHeight',
  >(field: K, values: readonly ProseStyle[K][], labels: readonly string[]) {
    return (
      <fieldset className="space-y-1.5">
        <legend className="text-xs font-semibold text-muted-foreground">
          {fieldLabels[field]}
        </legend>
        <div className="flex flex-wrap gap-1">
          {values.map((value, index) => (
            <Button
              key={value}
              size="sm"
              variant={style[field] === value ? 'outline' : 'ghost'}
              aria-pressed={style[field] === value}
              style={
                field === 'fontFamily'
                  ? { fontFamily: READER_FONTS[value as ProseStyle['fontFamily']] }
                  : undefined
              }
              onClick={() => update({ [field]: value })}
            >
              {labels[index]}
            </Button>
          ))}
        </div>
      </fieldset>
    );
  }

  const point = dragPoint ?? (view ? typographyPoint(position, view) : null);
  return (
    <Popover.Root open={open} onOpenChange={setOpen} modal={false}>
      <Popover.Trigger
        render={<Button variant="outline" />}
        className="reader-typography-fab fixed z-30 size-12 touch-none rounded-full bg-card/90 text-lg opacity-55 shadow-md backdrop-blur-sm hover:opacity-100 focus-visible:opacity-100 print:hidden"
        style={
          point
            ? {
                left: point.x,
                top: point.y,
                transition: dragPoint ? 'none' : 'left 180ms ease, top 180ms ease',
              }
            : { right: INSET, top: '45vh' }
        }
        aria-label={t('title')}
        data-testid="reader-typography-fab"
        onPointerDown={start}
        onPointerMove={move}
        onPointerUp={(e) => finish(e)}
        onPointerCancel={(e) => finish(e, true)}
        onLostPointerCapture={(e) => {
          if (drag.current) finish(e, true);
        }}
        onClick={(event) => {
          if (suppressClick.current && event.detail !== 0) {
            event.preventDefault();
            event.preventBaseUIHandler();
          }
        }}
      >
        Aa
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner
          side={position.side === 'right' ? 'left' : 'right'}
          align="center"
          sideOffset={8}
          collisionPadding={12}
          className="reader-typography-positioner z-40 print:hidden"
        >
          <Popover.Popup
            className="reader-typography-panel max-h-[min(80dvh,720px)] w-[340px] max-w-[calc(100vw-24px)] space-y-4 overflow-y-auto rounded-2xl border border-border bg-card p-4 text-foreground shadow-xl outline-none"
            data-testid="reader-typography-panel"
          >
            <div className="flex items-center justify-between">
              <Popover.Title className="text-sm font-semibold">{t('title')}</Popover.Title>
              <Popover.Close render={<Button size="sm" variant="ghost" />}>
                {t('close')}
              </Popover.Close>
            </div>
            <div className="flex gap-1">
              {(['global', 'language'] as const).map((value) => (
                <Button
                  key={value}
                  size="sm"
                  variant="ghost"
                  aria-pressed={scope === value}
                  onClick={() => setScope(value)}
                >
                  {t(value === 'global' ? 'allLanguages' : 'thisLanguage')}
                </Button>
              ))}
            </div>
            {choices('fontFamily', PROSE_STYLE_CHOICES.fontFamily as ProseStyle['fontFamily'][], [
              'Literata',
              'Garamond',
              'Inter',
              'Atkinson',
              '思源宋体',
              '思源黑体',
              t('system'),
            ])}
            <div>
              <label
                htmlFor="reader-font-size"
                className="text-xs font-semibold text-muted-foreground"
              >
                {t('fontSize')} · {style.fontSize}px
              </label>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={t('smaller')}
                  onClick={() =>
                    update({ fontSize: Math.min(36, Math.max(14, style.fontSize - 1)) })
                  }
                >
                  A−
                </Button>
                <input
                  id="reader-font-size"
                  type="range"
                  min="14"
                  max="36"
                  value={style.fontSize}
                  onChange={(event) => update({ fontSize: Number(event.target.value) })}
                  className="min-w-0 flex-1 accent-primary"
                />
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={t('larger')}
                  onClick={() =>
                    update({ fontSize: Math.max(14, Math.min(36, style.fontSize + 1)) })
                  }
                >
                  A+
                </Button>
              </div>
            </div>
            {choices(
              'lineHeight',
              [1.4, 1.9, 2.4, 2.9],
              ['compact', 'comfortable', 'airy', 'extra'].map((key) => t(key)),
            )}
            <input
              type="range"
              aria-label={t('lineHeight')}
              min="1"
              max="3.5"
              step="0.05"
              value={style.lineHeight}
              onChange={(event) => update({ lineHeight: Number(event.target.value) })}
              className="w-full accent-primary"
            />
            {choices('fontWeight', [400, 500, 600, 700], ['400', '500', '600', '700'])}
            {choices(
              'paragraphSpacing',
              [0.6, 1, 1.8],
              ['tight', 'normal', 'loose'].map((key) => t(key)),
            )}
            {choices(
              'pageWidth',
              ['narrow', 'medium', 'wide'],
              ['narrow', 'medium', 'wide'].map((key) => t(key)),
            )}
            {choices('textAlign', ['left', 'justify'], [t('left'), t('justify')])}
            {choices(
              'paperTheme',
              PROSE_STYLE_CHOICES.paperTheme as ProseStyle['paperTheme'][],
              ['auto', 'light', 'sepia', 'sage', 'dark'].map((key) => t(key)),
            )}
            <Button size="sm" variant="ghost" onClick={() => update({}, true)}>
              {t('reset')}
            </Button>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
