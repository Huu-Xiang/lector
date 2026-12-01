import { apiFetch } from './api-base';
import { refreshAccountSession } from './account-session';

export interface Profile {
  name: string | null;
  email: string | null;
  customDisplayName: string | null;
  aliasNumber: number;
  leaderboardVisible: boolean;
}

export type ProfileUpdate = Omit<Profile, 'email'> & { ok: true };

export interface LeaderboardEntry {
  rank: number;
  minutesRead: number;
  language: string;
  isCurrentUser: boolean;
  displayName: string | null;
  isAnonymous: boolean;
  aliasNumber: number;
  medal?: 'gold' | 'silver' | 'bronze' | null;
  awardCount?: number;
}

export interface LeaderboardMe extends Omit<LeaderboardEntry, 'isCurrentUser'> {
  totalParticipants: number;
  topPercent: number;
  nextRank: number | null;
  minutesToNextRank: number;
}

export interface WeeklyLeaderboard {
  weekStart: string;
  weekEnd: string;
  resetsAt: string;
  visible: boolean;
  totalParticipants: number;
  me: LeaderboardMe | null;
  neighbors: LeaderboardEntry[];
  top: LeaderboardEntry[];
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await apiFetch(path, { ...init, cache: 'no-store' });
  if (!response.ok) throw new Error(`Profile or leaderboard request failed (${response.status})`);
  return response.json() as Promise<T>;
}

export const getProfile = () => request<Profile>('/api/profile');
export const getWeeklyLeaderboard = () => request<WeeklyLeaderboard>('/api/stats/leaderboard');

export async function updateProfile(input: {
  name?: string;
  leaderboardVisible?: boolean;
}): Promise<ProfileUpdate> {
  const result = await request<ProfileUpdate>('/api/profile', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (input.name !== undefined) await refreshAccountSession();
  return result;
}
