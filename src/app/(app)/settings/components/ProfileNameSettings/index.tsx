'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { getProfile, updateProfile, type Profile } from '@/lib/leaderboard';

export function ProfileNameForm({ profile }: { profile: Profile }) {
  const t = useTranslations('settings.profile');
  const [name, setName] = useState(profile.customDisplayName ?? '');
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const count = Array.from(name).length;
  async function save(event: FormEvent) {
    event.preventDefault();
    if (count > 32) return;
    setStatus('saving');
    try {
      const result = await updateProfile({ name });
      setName(result.customDisplayName ?? '');
      setStatus('saved');
    } catch {
      setStatus('error');
    }
  }
  return (
    <form onSubmit={(event) => void save(event)} className="space-y-3">
      {profile.email && (
        <div>
          <p className="text-xs font-medium text-muted-foreground">{t('email')}</p>
          <p className="mt-1 text-sm break-all text-foreground">{profile.email}</p>
        </div>
      )}
      <div>
        <label htmlFor="profile-display-name" className="mb-1.5 block text-sm font-medium">
          {t('name')}
        </label>
        <div className="relative">
          <Input
            id="profile-display-name"
            name="displayName"
            autoComplete="nickname"
            maxLength={32}
            value={name}
            disabled={status === 'saving'}
            onChange={(event) => {
              setName(event.target.value);
              setStatus('idle');
            }}
            placeholder={t('anonymousAlias', { number: profile.aliasNumber })}
            aria-describedby="profile-name-hint profile-name-count"
            aria-invalid={count > 32}
            className="h-11 bg-background pe-14"
          />
          <span
            id="profile-name-count"
            className="pointer-events-none absolute inset-y-0 end-3 flex items-center text-xs text-muted-foreground tabular-nums"
          >
            {count}/32
          </span>
        </div>
      </div>
      <p id="profile-name-hint" className="text-xs leading-relaxed text-muted-foreground">
        {t('hint')}
      </p>
      {count > 32 && (
        <p role="alert" className="text-sm text-destructive">
          {t('tooLong')}
        </p>
      )}
      <div className="flex items-center gap-3 pb-1">
        <Button
          className="min-h-11"
          type="submit"
          size="sm"
          disabled={status === 'saving' || count > 32}
        >
          {t(status === 'saving' ? 'saving' : 'save')}
        </Button>
        <span
          role={status === 'error' ? 'alert' : 'status'}
          className={`text-xs ${status === 'error' ? 'text-destructive' : 'text-muted-foreground'}`}
        >
          {status === 'saved' ? t('saved') : status === 'error' ? t('saveFailed') : ''}
        </span>
      </div>
    </form>
  );
}

export default function ProfileNameSettings() {
  const t = useTranslations('settings.profile');
  const [profile, setProfile] = useState<Profile | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    getProfile()
      .then((result) => {
        if (live) {
          setProfile(result);
          setFailed(false);
        }
      })
      .catch(() => {
        if (live) setFailed(true);
      });
    return () => {
      live = false;
    };
  }, [attempt]);
  return (
    <section
      id="profile-name"
      className="panel scroll-mt-20 p-4 sm:p-6"
      data-testid="profile-name-settings"
    >
      <h2 className="mb-4 text-lg font-semibold text-foreground">{t('title')}</h2>
      {profile ? (
        <ProfileNameForm profile={profile} />
      ) : (
        <>
          <p role={failed ? 'alert' : 'status'} className="text-sm text-muted-foreground">
            {t(failed ? 'loadFailed' : 'loading')}
          </p>
          {failed && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setFailed(false);
                setAttempt((value) => value + 1);
              }}
            >
              {t('retry')}
            </Button>
          )}
        </>
      )}
    </section>
  );
}
