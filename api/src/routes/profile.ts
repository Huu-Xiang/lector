import { Hono } from 'hono';
import { db } from '../db';
import { getCurrentUserId } from '../lib/user';
import { cleanDisplayName, readPublicProfile } from '../lib/leaderboard';

const app = new Hono();
app.use('*', async (c, next) => {
  c.header('Cache-Control', 'no-store');
  await next();
});

function account(userId: string) {
  const hasUsers = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'user'")
    .get();
  return hasUsers
    ? (db.prepare('SELECT name, email FROM user WHERE id = ?').get(userId) as
        | { name: string; email: string }
        | undefined)
    : undefined;
}

function profile(userId: string) {
  const publicProfile = readPublicProfile(userId);
  const user = account(userId);
  return {
    name: user?.name ?? '',
    email: user?.email ?? '',
    customDisplayName: publicProfile.customDisplayName,
    aliasNumber: publicProfile.aliasNumber,
    leaderboardVisible: publicProfile.leaderboardVisible,
  };
}

app.get('/', (c) => c.json(profile(getCurrentUserId(c))));

app.patch('/', async (c) => {
  const userId = getCurrentUserId(c);
  let body: Record<string, unknown>;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }
  if (
    !body ||
    typeof body !== 'object' ||
    Array.isArray(body) ||
    Object.keys(body).some((key) => key !== 'name' && key !== 'leaderboardVisible')
  )
    return c.json({ error: 'Invalid profile fields' }, 400);
  let name: string | undefined;
  if ('name' in body) {
    if (typeof body.name !== 'string') return c.json({ error: 'Name must be a string' }, 400);
    name = cleanDisplayName(body.name);
    if (Array.from(name).length > 32)
      return c.json({ error: 'Name must be at most 32 characters' }, 400);
  }
  if ('leaderboardVisible' in body && typeof body.leaderboardVisible !== 'boolean')
    return c.json({ error: 'leaderboardVisible must be a boolean' }, 400);
  db.transaction(() => {
    const upsert = db.prepare(
      'INSERT INTO settings (userId, key, value) VALUES (?, ?, ?) ON CONFLICT(userId, key) DO UPDATE SET value = excluded.value',
    );
    if (name !== undefined) {
      if (name) {
        upsert.run(userId, 'customDisplayName', JSON.stringify(name));
        if (account(userId))
          db.prepare('UPDATE user SET name = ?, updatedAt = ? WHERE id = ?').run(
            name,
            Date.now(),
            userId,
          );
      } else
        db.prepare("DELETE FROM settings WHERE userId = ? AND key = 'customDisplayName'").run(
          userId,
        );
    }
    if ('leaderboardVisible' in body)
      upsert.run(userId, 'leaderboardVisible', JSON.stringify(body.leaderboardVisible));
  })();
  const result = profile(userId);
  return c.json({
    ok: true,
    name: result.name,
    customDisplayName: result.customDisplayName,
    aliasNumber: result.aliasNumber,
    leaderboardVisible: result.leaderboardVisible,
  });
});

export default app;
