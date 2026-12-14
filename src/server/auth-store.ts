import type { DatabaseSync } from 'node:sqlite';

export interface Login {
  verifier: string;
  nonce: string;
  destination: string;
}

export interface Identity {
  account: string;
  name: string;
}

export class AuthStore {
  constructor(private readonly db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS oidc_logins (
        key TEXT PRIMARY KEY, verifier TEXT NOT NULL, nonce TEXT NOT NULL,
        destination TEXT NOT NULL, expires INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS oidc_sessions (
        key TEXT PRIMARY KEY, account TEXT NOT NULL, name TEXT NOT NULL, expires INTEGER NOT NULL
      ) STRICT;
    `);
  }

  start(key: string, login: Login, now: number) {
    this.db.prepare('DELETE FROM oidc_logins WHERE expires <= ?').run(now);
    this.db
      .prepare('INSERT INTO oidc_logins VALUES (?,?,?,?,?)')
      .run(key, login.verifier, login.nonce, login.destination, now + 5 * 60_000);
  }

  consume(key: string, now: number): Login | undefined {
    return this.db
      .prepare(
        'DELETE FROM oidc_logins WHERE key=? AND expires>? RETURNING verifier, nonce, destination',
      )
      .get(key, now) as unknown as Login | undefined;
  }

  save(key: string, identity: Identity, now: number) {
    this.db
      .prepare('INSERT INTO oidc_sessions VALUES (?,?,?,?)')
      .run(key, identity.account, identity.name, now + SESSION_SECONDS * 1000);
  }

  lookup(key: string, now: number): Identity | undefined {
    return this.db
      .prepare('SELECT account, name FROM oidc_sessions WHERE key=? AND expires>?')
      .get(key, now) as unknown as Identity | undefined;
  }

  revoke(key: string) {
    this.db.prepare('DELETE FROM oidc_sessions WHERE key=?').run(key);
  }

  prune(now: number) {
    this.db.prepare('DELETE FROM oidc_logins WHERE expires <= ?').run(now);
    this.db.prepare('DELETE FROM oidc_sessions WHERE expires <= ?').run(now);
  }
}

export const SESSION_SECONDS = 8 * 60 * 60;
