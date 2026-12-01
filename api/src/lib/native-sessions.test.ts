import '../test-guard';
import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { NativeSessions, migrateNativeSessions } from './native-sessions';

function fixture() {
  const database = new Database(':memory:');
  database.exec(`CREATE TABLE user (id TEXT PRIMARY KEY, email TEXT, name TEXT, emailVerified INTEGER, twoFactorEnabled INTEGER);
    CREATE TABLE session (id TEXT PRIMARY KEY, userId TEXT, expiresAt TEXT);
    INSERT INTO user VALUES ('a','a@example.test','A',1,0);
    INSERT INTO session VALUES ('parent','a','2999-01-01T00:00:00.000Z');`);
  migrateNativeSessions(database);
  migrateNativeSessions(database);
  let now = Date.now();
  let suspended = false;
  const service = new NativeSessions(
    database,
    'https://readfox.app',
    () => now,
    () => suspended,
  );
  const issue = () => service.issue('a', 'parent');
  return {
    database,
    service,
    issue,
    advance: (ms: number) => {
      now += ms;
    },
    suspend: () => {
      suspended = true;
    },
  };
}

describe('device credentials', () => {
  test('hash-only storage, five minute access, rotation and reuse revoke every generation', () => {
    const { database, service, issue, advance } = fixture();
    const first = issue();
    expect(first.accessToken).toStartWith('rfna_');
    expect(first.refreshToken).toStartWith('rfnr_');
    expect(JSON.stringify(database.prepare('SELECT * FROM native_refresh').all())).not.toContain(
      first.refreshToken,
    );
    expect(service.access(first.accessToken).kind).toBe('valid');
    advance(300_001);
    expect(service.access(first.accessToken).kind).toBe('expired');
    const second = service.refresh(first.refreshToken)!;
    expect(second.refreshToken).not.toBe(first.refreshToken);
    expect(service.refresh(first.refreshToken)).toBeNull();
    expect(service.access(second.accessToken).kind).toBe('invalid');
  });
  test('revocation accepts spent refresh proof and is idempotent', () => {
    const { service, issue } = fixture();
    const first = issue();
    const next = service.refresh(first.refreshToken)!;
    service.revoke(first.refreshToken);
    service.revoke(first.refreshToken);
    expect(service.refresh(next.refreshToken)).toBeNull();
  });
  test('parent removal, suspension, absolute expiry and wrong issuer fail closed', () => {
    for (const reason of ['parent', 'suspended', 'expiry', 'issuer']) {
      const { database, service, issue, advance, suspend } = fixture();
      const creds = issue();
      if (reason === 'parent') database.exec('DELETE FROM session');
      if (reason === 'suspended') suspend();
      if (reason === 'expiry') advance(30 * 86400_000);
      if (reason === 'issuer')
        database.exec("UPDATE native_families SET issuer = 'https://evil.test'");
      expect(service.access(creds.accessToken).kind).toBe('invalid');
      expect(service.refresh(creds.refreshToken)).toBeNull();
    }
  });
});

test('concurrent refresh attempts have one winner and reuse invalidates that winner', async () => {
  const { service, issue } = fixture();
  const first = issue();
  const results = await Promise.all([
    Promise.resolve().then(() => service.refresh(first.refreshToken)),
    Promise.resolve().then(() => service.refresh(first.refreshToken)),
  ]);
  expect(results.filter(Boolean)).toHaveLength(1);
  expect(service.access(results.find(Boolean)!.accessToken).kind).toBe('invalid');
});
