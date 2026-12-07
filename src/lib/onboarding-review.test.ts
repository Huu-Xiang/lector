import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.hoisted(() => vi.fn());
vi.mock('./api-base', () => ({ apiFetch, lectorMode: () => 'selfhost' }));
import { completeOnboardingAfterReview } from './onboarding';

describe('completion after a review', () => {
  beforeEach(() => apiFetch.mockReset());

  it('completes an active onboarding run', async () => {
    apiFetch.mockResolvedValueOnce(Response.json({ progress: { status: 'in_progress' } }));
    apiFetch.mockResolvedValueOnce(Response.json({ progress: { status: 'completed' } }));
    await completeOnboardingAfterReview();
    expect(apiFetch).toHaveBeenCalledWith('/api/onboarding/complete', { method: 'POST' });
  });

  it.each(['completed', 'skipped', null])('leaves %s onboarding unchanged', async (status) => {
    apiFetch.mockResolvedValueOnce(Response.json({ progress: status ? { status } : null }));
    await completeOnboardingAfterReview();
    expect(apiFetch).toHaveBeenCalledTimes(1);
  });

  it('propagates completion failure so a later review can retry', async () => {
    apiFetch.mockResolvedValueOnce(Response.json({ progress: { status: 'in_progress' } }));
    apiFetch.mockRejectedValueOnce(new Error('offline'));
    await expect(completeOnboardingAfterReview()).rejects.toThrow('offline');
  });
});
