'use client';

import { Popover } from '@base-ui/react/popover';
import { AudioLines, Play, Square } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { AppLink as Link } from '@/lib/app-navigation';
import { getEntitlements } from '@/lib/data-layer';
import { Button } from '@/components/ui/button';

type Gender = 'female' | 'male';

export default function VoicePopover({
  gender,
  standard,
  onStandard,
  onGenderChange,
}: {
  gender: Gender;
  standard: boolean;
  onStandard: () => void;
  onGenderChange: (value: Gender) => void;
}) {
  const t = useTranslations('library.audiobook');
  const [open, setOpen] = useState(false);
  const [paid, setPaid] = useState<boolean | null>(null);
  const [playing, setPlaying] = useState<Gender | null>(null);
  const audio = useRef<HTMLAudioElement | null>(null);
  function stop() {
    audio.current?.pause();
    audio.current = null;
    setPlaying(null);
  }
  useEffect(
    () => () => {
      audio.current?.pause();
      audio.current = null;
    },
    [],
  );
  useEffect(() => {
    if (!open) return;
    let active = true;
    void getEntitlements()
      .then((ent) => {
        if (active && ent) setPaid(ent.plan !== 'free');
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [open]);
  function preview(value: Gender) {
    if (playing === value) {
      stop();
      return;
    }
    stop();
    const next = new Audio(`/audio/studio-${value}-preview.mp3`);
    audio.current = next;
    next.onended = () => {
      if (audio.current === next) {
        audio.current = null;
        setPlaying(null);
      }
    };
    setPlaying(value);
    void next.play().catch(() => {
      if (audio.current === next) {
        audio.current = null;
        setPlaying(null);
      }
    });
  }
  return (
    <Popover.Root
      open={open}
      onOpenChange={(value) => {
        setOpen(value);
        if (!value) stop();
      }}
    >
      <Popover.Trigger
        render={
          <Button
            variant="ghost"
            size="sm"
            className="min-h-11 shrink-0 text-primary"
            data-testid="listen-voice-gender"
          />
        }
      >
        <AudioLines className="size-4" aria-hidden="true" /> {t('voice')}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner sideOffset={8} align="end" className="z-50 max-w-[calc(100vw-2rem)]">
          <Popover.Popup className="w-80 max-w-[calc(100vw-2rem)] rounded-xl border border-border bg-popover p-4 text-popover-foreground shadow-lg outline-none">
            <Popover.Title className="font-semibold">{t('voice')}</Popover.Title>
            <button
              type="button"
              aria-pressed={standard}
              onClick={onStandard}
              className="mt-3 min-h-11 w-full rounded-lg border border-border bg-background p-3 text-left text-sm aria-pressed:border-primary aria-pressed:font-semibold"
            >
              {t('standardVoice')}
            </button>
            <div className="mt-2 rounded-lg border border-primary/25 bg-[var(--primary-soft)] p-3">
              <p className="flex items-center gap-2 text-sm font-semibold">
                <AudioLines className="size-4 text-primary" aria-hidden="true" />
                {t('studioVoice')} <span className="text-xs">PRO</span>
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                {(['female', 'male'] as const).map((value) => (
                  <div
                    key={value}
                    className="flex items-center rounded-lg border border-border bg-card"
                  >
                    <button
                      type="button"
                      className="min-h-11 px-2 text-sm font-medium aria-pressed:text-primary aria-pressed:underline"
                      aria-pressed={!standard && gender === value}
                      onClick={() => onGenderChange(value)}
                    >
                      {t(value)}
                    </button>
                    <button
                      type="button"
                      className="grid size-11 place-items-center text-foreground"
                      aria-label={t(playing === value ? 'stopPreview' : 'playPreview', {
                        voice: t(value),
                      })}
                      aria-pressed={playing === value}
                      onClick={() => preview(value)}
                    >
                      {playing === value ? (
                        <Square className="size-4" aria-hidden="true" />
                      ) : (
                        <Play className="size-4" aria-hidden="true" />
                      )}
                    </button>
                  </div>
                ))}
              </div>
            </div>
            {paid === false && (
              <p className="mt-3 text-sm">
                {t('voiceUpgrade')}{' '}
                <Link
                  href="/pricing"
                  className="inline-flex min-h-11 items-center font-semibold text-primary underline"
                >
                  {t('upgradeLink')} →
                </Link>
              </p>
            )}
            {paid === true && (
              <p className="mt-3 text-sm font-semibold text-primary">{t('perkIncluded')}</p>
            )}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
