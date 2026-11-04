import { createPostgresFixture, type PostgresFixture } from "./helpers/postgres-fixture";
import { afterAll as closeFixtures } from "vitest";
import { beforeAll, describe, expect, it } from 'vitest';
import fs from 'fs';
import path from 'path';

let db: PostgresFixture["database"];
let fixture: PostgresFixture;

beforeAll(async () => {
  fixture = await createPostgresFixture();
  db = fixture.database;
});

describe('authentication security schema', () => {
  it('creates user security state and an append-only event ledger', async () => {
    const userColumns = (await db.query("SELECT column_name AS name FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='users'", [])).rows as { name: string }[];
    expect(userColumns.map((column) => column.name)).toEqual(expect.arrayContaining([
      'password_changed_at',
      'password_changed_by',
      'must_change_password',
      'last_security_event_at',
    ]));

    const eventColumns = (await db.query("SELECT column_name AS name FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='auth_security_events'", [])).rows as { name: string }[];
    expect(eventColumns.map((column) => column.name)).toEqual(expect.arrayContaining([
      'event_type',
      'actor_user_id',
      'target_user_id',
      'outcome',
      'reason_code',
      'request_id',
      'metadata_json',
      'created_at',
    ]));

    (await db.query(`
      INSERT INTO auth_security_events (
        id, event_type, outcome, request_id, metadata_json
      ) VALUES ($1, $2, $3, $4, $5)
    `, ['event-1', 'password_change', 'success', 'request-1', '{}']));

    await expect(db.query("UPDATE auth_security_events SET outcome = 'failure' WHERE id = 'event-1'", [])).rejects.toThrow();
    await expect(db.query("DELETE FROM auth_security_events WHERE id = 'event-1'", [])).rejects.toThrow();
  });
});

closeFixtures(async () => { await fixture?.close(); });
