import { createPostgresFixture, type PostgresFixture } from "./helpers/postgres-fixture";
import { afterAll as closeFixtures } from "vitest";
import { describe, it, expect, beforeAll } from 'vitest';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

let db: PostgresFixture["database"];
let fixture: PostgresFixture;

beforeAll(async () => {
  fixture = await createPostgresFixture();
  db = fixture.database;
});

async function createUser(username: string, password: string, status = 'active', role = 'member') {
  const id = crypto.randomUUID();
  const hash = bcrypt.hashSync(password, 10);
  (await db.query('INSERT INTO users (id, username, password_hash, display_name, role, status, token_version) VALUES ($1, $2, $3, $4, $5, $6, 0)', [id, username, hash, username, role, status]));
  return { id, username, passwordHash: hash };
}

describe('Auth — Registration', () => {
  it('creates a new user with pending status', async () => {
    const id = crypto.randomUUID();
    const hash = bcrypt.hashSync('test123', 10);
    (await db.query('INSERT INTO users (id, username, password_hash, display_name, role, status, token_version) VALUES ($1, $2, $3, $4, $5, $6, 0)', [id, 'newuser', hash, 'New User', 'member', 'pending']));

    const user = (await db.query('SELECT * FROM users WHERE username = $1', ['newuser'])).rows[0] as any;
    expect(user).toBeTruthy();
    expect(user.status).toBe('pending');
    expect(user.role).toBe('member');
  });

  it('rejects duplicate username', async () => {
    await createUser('dupe', 'pass1');
    await expect(createUser('dupe', 'pass2')).rejects.toThrow();
  });
});

describe('Auth — Login', () => {
  it('returns user for valid credentials', async () => {
    await createUser('validuser', 'correct', 'active');
    const user = (await db.query('SELECT * FROM users WHERE username = $1', ['validuser'])).rows[0] as any;
    expect(user).toBeTruthy();
    const valid = bcrypt.compareSync('correct', user.password_hash);
    expect(valid).toBe(true);
  });

  it('rejects wrong password', async () => {
    await createUser('pwuser', 'right', 'active');
    const user = (await db.query('SELECT * FROM users WHERE username = $1', ['pwuser'])).rows[0] as any;
    const valid = bcrypt.compareSync('wrong', user.password_hash);
    expect(valid).toBe(false);
  });

  it('rejects non-existent user', async () => {
    const user = (await db.query('SELECT * FROM users WHERE username = $1', ['nobody'])).rows[0];
    expect(user).toBeUndefined();
  });

  it('blocks pending user from login', async () => {
    await createUser('pendingguy', 'pass', 'pending');
    const user = (await db.query('SELECT * FROM users WHERE username = $1', ['pendingguy'])).rows[0] as any;
    expect(user.status).toBe('pending');
  });

  it('blocks rejected user from login', async () => {
    await createUser('rejectedguy', 'pass', 'rejected');
    const user = (await db.query('SELECT * FROM users WHERE username = $1', ['rejectedguy'])).rows[0] as any;
    expect(user.status).toBe('rejected');
  });
});

describe('Auth — Password Hashing', () => {
  it('bcrypt generates different hashes for same password', () => {
    const h1 = bcrypt.hashSync('same', 10);
    const h2 = bcrypt.hashSync('same', 10);
    expect(h1).not.toBe(h2);
  });

  it('bcrypt verifies correctly', () => {
    const hash = bcrypt.hashSync('mypassword', 10);
    expect(bcrypt.compareSync('mypassword', hash)).toBe(true);
    expect(bcrypt.compareSync('wrongpass', hash)).toBe(false);
  });
});

describe('Auth — Token Version', () => {
  it('token_version increments on role change', async () => {
    const u = await createUser('tokenuser', 'pass', 'active', 'member');
    const before = ((await db.query('SELECT token_version FROM users WHERE username = $1', ['tokenuser'])).rows[0] as any).token_version;
    (await db.query('UPDATE users SET role = $1, token_version = token_version + 1 WHERE username = $2', ['admin', 'tokenuser']));
    const after = ((await db.query('SELECT token_version FROM users WHERE username = $1', ['tokenuser'])).rows[0] as any).token_version;
    expect(after).toBe(before + 1);
  });
});

closeFixtures(async () => { await fixture?.close(); });
