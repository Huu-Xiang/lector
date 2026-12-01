import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./api-base', () => ({ apiFetch: vi.fn() }));
vi.mock('./account-session', () => ({ refreshAccountSession: vi.fn() }));

import { apiFetch } from './api-base';
import { refreshAccountSession } from './account-session';
import { getProfile, getWeeklyLeaderboard, updateProfile } from './leaderboard';

beforeEach(() => vi.resetAllMocks());

describe('profile and leaderboard transport', () => {
  it('reads fresh account-wide data without an active language filter', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce(Response.json({ aliasNumber: 1234 }));
    expect(await getProfile()).toEqual({ aliasNumber: 1234 });
    expect(apiFetch).toHaveBeenLastCalledWith('/api/profile', { cache: 'no-store' });
    vi.mocked(apiFetch).mockResolvedValueOnce(Response.json({ visible: true }));
    expect(await getWeeklyLeaderboard()).toEqual({ visible: true });
    expect(apiFetch).toHaveBeenLastCalledWith('/api/stats/leaderboard', { cache: 'no-store' });
  });

  it.each(['Fox', ''])('refreshes the shared session after saving name %j', async (name) => {
    vi.mocked(apiFetch).mockResolvedValue(Response.json({ ok: true, customDisplayName: name }));
    await expect(updateProfile({ name })).resolves.toMatchObject({ ok: true });
    expect(apiFetch).toHaveBeenCalledWith('/api/profile', {
      method: 'PATCH',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    });
    expect(refreshAccountSession).toHaveBeenCalledTimes(1);
  });

  it('does not refresh the account for a visibility-only change or failed save', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce(Response.json({ ok: true }));
    await updateProfile({ leaderboardVisible: false });
    expect(refreshAccountSession).not.toHaveBeenCalled();
    vi.mocked(apiFetch).mockResolvedValueOnce(Response.json({ error: 'invalid' }, { status: 400 }));
    await expect(updateProfile({ name: 'Fox' })).rejects.toThrow('400');
    expect(refreshAccountSession).not.toHaveBeenCalled();
  });

  it('rejects failed loads rather than inventing empty profile or rankings', async () => {
    vi.mocked(apiFetch).mockResolvedValue(Response.json({}, { status: 503 }));
    await expect(getProfile()).rejects.toThrow('503');
    await expect(getWeeklyLeaderboard()).rejects.toThrow('503');
  });
});
