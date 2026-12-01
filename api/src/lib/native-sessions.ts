import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Database } from 'bun:sqlite';
import { db } from '../db';
import { isSuspended } from './account-flags';

export const NATIVE_ORIGIN = 'capacitor://localhost';
export const NATIVE_TRANSPORT = 'device-v1';
const audience = 'readfox-ios';
export const secretHash = (value: string) => createHash('sha256').update(value).digest('hex');
const secret = (prefix: string) => prefix + randomBytes(32).toString('hex');

export function migrateNativeSessions(database: Database): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS native_families (
      id TEXT PRIMARY KEY, userId TEXT NOT NULL, parentId TEXT NOT NULL,
      issuer TEXT NOT NULL, audience TEXT NOT NULL, generation INTEGER NOT NULL DEFAULT 0,
      createdAt INTEGER NOT NULL, expiresAt INTEGER NOT NULL, revokedAt INTEGER
    );
    CREATE INDEX IF NOT EXISTS native_family_expiry ON native_families(expiresAt);
    CREATE TABLE IF NOT EXISTS native_access (
      hash TEXT PRIMARY KEY, familyId TEXT NOT NULL, userId TEXT NOT NULL,
      generation INTEGER NOT NULL, createdAt INTEGER NOT NULL, expiresAt INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS native_access_family ON native_access(familyId);
    CREATE TABLE IF NOT EXISTS native_refresh (
      hash TEXT PRIMARY KEY, familyId TEXT NOT NULL, userId TEXT NOT NULL,
      generation INTEGER NOT NULL, createdAt INTEGER NOT NULL, expiresAt INTEGER NOT NULL, consumedAt INTEGER
    );
    CREATE INDEX IF NOT EXISTS native_refresh_family ON native_refresh(familyId);
  `);
}

interface Family {
  id: string;
  userId: string;
  parentId: string;
  issuer: string;
  audience: string;
  generation: number;
  expiresAt: number;
  revokedAt: number | null;
}
export interface NativeCredentials {
  accessToken: string;
  refreshToken: string;
  accessExpiresAt: number;
  expiresAt: number;
}
export type NativeAccess = { kind: 'valid'; family: Family } | { kind: 'expired' | 'invalid' };

export class NativeSessions {
  constructor(
    private database: Database,
    private issuer: string,
    private now: () => number = Date.now,
    private suspended: (userId: string) => boolean = isSuspended,
  ) {}

  private parent(userId: string, parentId: string): number {
    const row = this.database
      .prepare(
        `SELECT s.expiresAt FROM session s JOIN user u ON u.id = s.userId
      WHERE s.id = ? AND s.userId = ?`,
      )
      .get(parentId, userId) as { expiresAt: string | number } | null;
    return row ? new Date(row.expiresAt).getTime() : 0;
  }

  active(id: string): Family | null {
    const family = this.database
      .prepare('SELECT * FROM native_families WHERE id = ?')
      .get(id) as Family | null;
    if (
      !family ||
      family.revokedAt !== null ||
      family.expiresAt <= this.now() ||
      family.issuer !== this.issuer ||
      family.audience !== audience ||
      family.userId === 'local' ||
      !(this.parent(family.userId, family.parentId) > this.now()) ||
      this.suspended(family.userId)
    )
      return null;
    return family;
  }

  issue(userId: string, parentId: string): NativeCredentials {
    return this.database.transaction(() => {
      const now = this.now();
      const expiresAt = Math.min(now + 30 * 86400_000, this.parent(userId, parentId));
      if (userId === 'local' || !(expiresAt > now) || this.suspended(userId))
        throw new Error('Invalid native session');
      const family: Family = {
        id: randomUUID(),
        userId,
        parentId,
        issuer: this.issuer,
        audience,
        generation: 0,
        expiresAt,
        revokedAt: null,
      };
      this.database
        .prepare(
          `INSERT INTO native_families
        (id,userId,parentId,issuer,audience,createdAt,expiresAt) VALUES (?,?,?,?,?,?,?)`,
        )
        .run(family.id, userId, parentId, this.issuer, audience, now, expiresAt);
      this.maintain();
      return this.credentials(family);
    })();
  }

  private credentials(family: Family): NativeCredentials {
    const now = this.now();
    const accessToken = secret('rfna_');
    const refreshToken = secret('rfnr_');
    const accessExpiresAt = Math.min(now + 300_000, family.expiresAt);
    this.database
      .prepare('INSERT INTO native_access VALUES (?,?,?,?,?,?)')
      .run(
        secretHash(accessToken),
        family.id,
        family.userId,
        family.generation,
        now,
        accessExpiresAt,
      );
    this.database
      .prepare('INSERT INTO native_refresh VALUES (?,?,?,?,?,?,NULL)')
      .run(
        secretHash(refreshToken),
        family.id,
        family.userId,
        family.generation,
        now,
        family.expiresAt,
      );
    return { accessToken, refreshToken, accessExpiresAt, expiresAt: family.expiresAt };
  }

  access(token: string): NativeAccess {
    if (!/^rfna_[a-f0-9]{64}$/.test(token)) return { kind: 'invalid' };
    const row = this.database
      .prepare('SELECT familyId,expiresAt FROM native_access WHERE hash = ?')
      .get(secretHash(token)) as { familyId: string; expiresAt: number } | null;
    const family = row && this.active(row.familyId);
    if (!row || !family) return { kind: 'invalid' };
    return row.expiresAt <= this.now() ? { kind: 'expired' } : { kind: 'valid', family };
  }

  refresh(token: string): NativeCredentials | null {
    if (!/^rfnr_[a-f0-9]{64}$/.test(token)) return null;
    return this.database
      .transaction(() => {
        const row = this.database
          .prepare('SELECT familyId, consumedAt, generation FROM native_refresh WHERE hash = ?')
          .get(secretHash(token)) as {
          familyId: string;
          consumedAt: number | null;
          generation: number;
        } | null;
        if (!row) return null;
        const family = this.active(row.familyId);
        if (!family) return null;
        if (row.consumedAt !== null || row.generation !== family.generation) {
          this.revokeFamily(family.id);
          return null;
        }
        this.database
          .prepare('UPDATE native_refresh SET consumedAt = ? WHERE hash = ?')
          .run(this.now(), secretHash(token));
        this.database
          .prepare('UPDATE native_families SET generation = generation + 1 WHERE id = ?')
          .run(family.id);
        family.generation++;
        return this.credentials(family);
      })
      .immediate();
  }

  refreshFamily(token: string): string | null {
    if (!/^rfnr_[a-f0-9]{64}$/.test(token)) return null;
    const row = this.database
      .prepare('SELECT familyId FROM native_refresh WHERE hash = ?')
      .get(secretHash(token)) as { familyId: string } | null;
    return row?.familyId ?? null;
  }

  revoke(token: string): void {
    if (!/^rfnr_[a-f0-9]{64}$/.test(token)) return;
    const row = this.database
      .prepare('SELECT familyId FROM native_refresh WHERE hash = ?')
      .get(secretHash(token)) as { familyId: string } | null;
    if (row) this.revokeFamily(row.familyId);
  }

  private revokeFamily(id: string) {
    this.database
      .prepare('UPDATE native_families SET revokedAt = COALESCE(revokedAt, ?) WHERE id = ?')
      .run(this.now(), id);
  }

  private maintain() {
    const rows = this.database
      .prepare('SELECT id FROM native_families WHERE expiresAt <= ? LIMIT 100')
      .all(this.now()) as { id: string }[];
    for (const { id } of rows) {
      this.database.prepare('DELETE FROM native_access WHERE familyId = ?').run(id);
      this.database.prepare('DELETE FROM native_refresh WHERE familyId = ?').run(id);
      this.database.prepare('DELETE FROM native_families WHERE id = ?').run(id);
    }
  }
}

export const nativeSessions = () =>
  new NativeSessions(db, new URL(process.env.BETTER_AUTH_URL || 'http://localhost:3457').origin);
export const nativeProofEndpoint = (method: string, path: string) =>
  method === 'POST' &&
  (path === '/api/native-session/refresh' || path === '/api/native-session/revoke');
