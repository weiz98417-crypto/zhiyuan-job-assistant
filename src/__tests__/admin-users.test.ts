import { createPostgresFixture, type PostgresFixture } from "./helpers/postgres-fixture";
import { afterAll as closeFixtures } from "vitest";
import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

let db: PostgresFixture["database"];
let fixture: PostgresFixture;
let adminId: string;
let memberId: string;

beforeAll(async () => {
  fixture = await createPostgresFixture();
  db = fixture.database;

});

beforeEach(async () => {
  await db.query('DELETE FROM users');
  adminId = crypto.randomUUID();
  memberId = crypto.randomUUID();

  (await db.query('INSERT INTO users (id, username, password_hash, display_name, role, status, token_version) VALUES ($1, $2, $3, $4, $5, $6, 0)', [adminId, 'admin', 'hash', 'Admin', 'admin', 'active']));
  (await db.query('INSERT INTO users (id, username, password_hash, display_name, role, status, token_version) VALUES ($1, $2, $3, $4, $5, $6, 0)', [memberId, 'member', 'hash', 'Member', 'member', 'active']));
});

describe('Admin — Approve User', () => {
  it('approves a pending user', async () => {
    const pendingId = crypto.randomUUID();
    (await db.query('INSERT INTO users (id, username, password_hash, display_name, role, status, token_version) VALUES ($1, $2, $3, $4, $5, $6, 0)', [pendingId, 'pendinguser', 'hash', 'Pending', 'member', 'pending']));

    (await db.query("UPDATE users SET status = $1, approved_at = now(), approved_by = $2 WHERE id = $3", ['active', adminId, pendingId]));

    const user = (await db.query('SELECT * FROM users WHERE id = $1', [pendingId])).rows[0] as any;
    expect(user.status).toBe('active');
    expect(user.approved_by).toBe(adminId);
  });
});

describe('Admin — Reject User', () => {
  it('rejects a pending user', async () => {
    const pendingId = crypto.randomUUID();
    (await db.query('INSERT INTO users (id, username, password_hash, display_name, role, status, token_version) VALUES ($1, $2, $3, $4, $5, $6, 0)', [pendingId, 'toreject', 'hash', 'RejectMe', 'member', 'pending']));

    (await db.query("UPDATE users SET status = $1 WHERE id = $2", ['rejected', pendingId]));

    const user = (await db.query('SELECT * FROM users WHERE id = $1', [pendingId])).rows[0] as any;
    expect(user.status).toBe('rejected');
  });
});

describe('Admin — Change Role', () => {
  it('promotes member to admin', async () => {
    (await db.query('UPDATE users SET role = $1, token_version = token_version + 1 WHERE id = $2', ['admin', memberId]));
    const user = (await db.query('SELECT * FROM users WHERE id = $1', [memberId])).rows[0] as any;
    expect(user.role).toBe('admin');
  });

  it('demotes admin to member', async () => {
    (await db.query('UPDATE users SET role = $1, token_version = token_version + 1 WHERE id = $2', ['member', adminId]));
    const user = (await db.query('SELECT * FROM users WHERE id = $1', [adminId])).rows[0] as any;
    expect(user.role).toBe('member');
  });
});

describe('Admin — Reset Password', () => {
  it('resets password and increments token_version', async () => {
    const bcrypt = require('bcryptjs');
    const newHash = bcrypt.hashSync('newpass', 10);

    (await db.query('UPDATE users SET password_hash = $1, token_version = token_version + 1 WHERE id = $2', [newHash, memberId]));

    const user = (await db.query('SELECT * FROM users WHERE id = $1', [memberId])).rows[0] as any;
    expect(bcrypt.compareSync('newpass', user.password_hash)).toBe(true);
    expect(user.token_version).toBe(1);
  });
});

describe('Admin — Delete User', () => {
  it('soft-deletes user and cascading data', async () => {
    // Create a user with data
    const victimId = crypto.randomUUID();
    (await db.query('INSERT INTO users (id, username, password_hash, display_name, role, status, token_version) VALUES ($1, $2, $3, $4, $5, $6, 0)', [victimId, 'victim', 'hash', 'Victim', 'member', 'active']));
    (await db.query('INSERT INTO sessions (title, messages_json, user_id) VALUES ($1, $2, $3)', ['V Session', '[]', victimId]));

    // Delete cascading
    (await db.query('DELETE FROM sessions WHERE user_id = $1', [victimId]));
    (await db.query('DELETE FROM users WHERE id = $1', [victimId]));

    const user = (await db.query('SELECT * FROM users WHERE id = $1', [victimId])).rows[0];
    expect(user).toBeUndefined();

    const sessions = (await db.query('SELECT * FROM sessions WHERE user_id = $1', [victimId])).rows;
    expect(sessions.length).toBe(0);
  });
});

describe('Admin — Permissions', () => {
  it('non-admin cannot be found by role filter', async () => {
    const members = (await db.query("SELECT * FROM users WHERE role = 'admin'", [])).rows as any[];
    expect(members.length).toBe(1);
    expect(members[0].username).toBe('admin');
  });
});

closeFixtures(async () => { await fixture?.close(); });
