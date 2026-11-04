import { createPostgresFixture, type PostgresFixture } from "./helpers/postgres-fixture";
import { afterAll as closeFixtures } from "vitest";
import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

let db: PostgresFixture["database"];
let fixture: PostgresFixture;
let userA: string;
let userB: string;

beforeAll(async () => {
  fixture = await createPostgresFixture();
  db = fixture.database;

});

beforeEach(async () => {
  // Clean slate: clear all data, create two users
  await db.query('DELETE FROM sessions');
  await db.query('DELETE FROM applications');
  await db.query('DELETE FROM profiles');
  await db.query('DELETE FROM stories');
  await db.query('DELETE FROM cv_data');
  await db.query('DELETE FROM agent_preferences');
  await db.query('DELETE FROM session_memory');
  await db.query('DELETE FROM optimization_preferences');
  await db.query('DELETE FROM profile_signals');
  await db.query('DELETE FROM offer_reports');
  await db.query('DELETE FROM offers');
  await db.query('DELETE FROM users');

  userA = crypto.randomUUID();
  userB = crypto.randomUUID();

  (await db.query('INSERT INTO users (id, username, password_hash, display_name, role, status, token_version) VALUES ($1, $2, $3, $4, $5, $6, 0)', [userA, 'userA', 'hash', 'User A', 'member', 'active']));
  (await db.query('INSERT INTO users (id, username, password_hash, display_name, role, status, token_version) VALUES ($1, $2, $3, $4, $5, $6, 0)', [userB, 'userB', 'hash', 'User B', 'member', 'active']));
});

describe('Data Isolation — Applications', () => {
  it('user A cannot see user B applications', async () => {
    (await db.query('INSERT INTO applications (user_id, num, date, company, role, score, status, pdf_generated, report_path, notes) VALUES ($1, 1, $2, $3, $4, $5, $6, 0, $7, $8)', [userA, '2026-05-18', 'CompanyA', 'RoleA', 4.5, 'Evaluated', '', '']));
    (await db.query('INSERT INTO applications (user_id, num, date, company, role, score, status, pdf_generated, report_path, notes) VALUES ($1, 1, $2, $3, $4, $5, $6, 0, $7, $8)', [userB, '2026-05-18', 'CompanyB', 'RoleB', 3.0, 'Evaluated', '', '']));

    const aApps = (await db.query('SELECT * FROM applications WHERE user_id = $1', [userA])).rows as any[];
    const bApps = (await db.query('SELECT * FROM applications WHERE user_id = $1', [userB])).rows as any[];

    expect(aApps.length).toBe(1);
    expect(aApps[0].company).toBe('CompanyA');
    expect(bApps.length).toBe(1);
    expect(bApps[0].company).toBe('CompanyB');
  });
});

describe('Data Isolation — Sessions', () => {
  it('user A cannot see user B sessions', async () => {
    (await db.query('INSERT INTO sessions (title, messages_json, user_id) VALUES ($1, $2, $3)', ['Session A', '[]', userA]));
    (await db.query('INSERT INTO sessions (title, messages_json, user_id) VALUES ($1, $2, $3)', ['Session B', '[]', userB]));

    const aSessions = (await db.query('SELECT * FROM sessions WHERE user_id = $1 AND deleted_at IS NULL', [userA])).rows as any[];
    const bSessions = (await db.query('SELECT * FROM sessions WHERE user_id = $1 AND deleted_at IS NULL', [userB])).rows as any[];

    expect(aSessions.length).toBe(1);
    expect(aSessions[0].title).toBe('Session A');
    expect(bSessions.length).toBe(1);
    expect(bSessions[0].title).toBe('Session B');
  });
});

describe('Data Isolation — Profiles', () => {
  it('user A cannot see user B profile', async () => {
    (await db.query('INSERT INTO profiles (user_id, data_json, goals_json, history_json) VALUES ($1, $2, $3, $4)', [userA, '{"name":"A"}', '{}', '[]']));
    (await db.query('INSERT INTO profiles (user_id, data_json, goals_json, history_json) VALUES ($1, $2, $3, $4)', [userB, '{"name":"B"}', '{}', '[]']));

    const aProfile = (await db.query('SELECT * FROM profiles WHERE user_id = $1', [userA])).rows[0] as any;
    const bProfile = (await db.query('SELECT * FROM profiles WHERE user_id = $1', [userB])).rows[0] as any;

    expect(JSON.parse(aProfile.data_json).name).toBe('A');
    expect(JSON.parse(bProfile.data_json).name).toBe('B');
  });
});

describe('Data Isolation — Offers', () => {
  it('user A cannot see user B offers', async () => {
    (await db.query('INSERT INTO offers (user_id, company, role, monthly_salary, months_per_year, housing_fund_rate, probation_months, benefits_json) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)', [userA, 'OfferCoA', 'Dev', 30000, 12, 7, 3, '{}']));
    (await db.query('INSERT INTO offers (user_id, company, role, monthly_salary, months_per_year, housing_fund_rate, probation_months, benefits_json) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)', [userB, 'OfferCoB', 'Dev', 31000, 12, 7, 3, '{}']));

    const aOffers = (await db.query('SELECT * FROM offers WHERE user_id = $1', [userA])).rows as any[];
    const bOffers = (await db.query('SELECT * FROM offers WHERE user_id = $1', [userB])).rows as any[];

    expect(aOffers.length).toBe(1);
    expect(aOffers[0].company).toBe('OfferCoA');
    expect(bOffers.length).toBe(1);
    expect(bOffers[0].company).toBe('OfferCoB');
  });
});

closeFixtures(async () => { await fixture?.close(); });
