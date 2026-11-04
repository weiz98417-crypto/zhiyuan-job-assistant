import { createPostgresFixture, type PostgresFixture } from "./helpers/postgres-fixture";
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

let repositories: Awaited<ReturnType<typeof loadRepositories>>;
let fixture: PostgresFixture;
let database: PostgresFixture["database"];

async function loadRepositories() {
  const { getDataRepositories } = await import('@/lib/data-repositories');
  return getDataRepositories();
}

beforeAll(async () => {
  fixture = await createPostgresFixture();
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiyuan-auth-security-'));

  repositories = await loadRepositories();
  database = fixture.database;

  await repositories.users.create({
    id: 'user-1',
    username: 'memberone',
    passwordHash: 'old-hash',
    displayName: 'Member One',
    email: 'member@example.com',
    role: 'member',
    status: 'active',
  });
  await repositories.users.create({
    id: 'owner-1',
    username: 'owner',
    passwordHash: 'owner-hash',
    displayName: 'Owner',
    email: 'owner@example.com',
    role: 'superadmin',
    status: 'active',
  });
});

afterAll(async () => {
  await fixture.close();
});

describe('authentication security repository', () => {
  it('commits a self password change and its event atomically', async () => {
    const changed = await repositories.users.changeOwnPassword({
      userId: 'user-1',
      passwordHash: 'new-hash',
      changedBy: 'user-1',
      event: {
        id: 'event-1',
        eventType: 'password_change',
        actorUserId: 'user-1',
        targetUserId: 'user-1',
        actorRole: 'member',
        outcome: 'success',
        requestId: 'request-1',
        metadata: {},
      },
    });

    expect(changed).toBe(true);
    const user = await repositories.users.findById('user-1');
    expect(user).toMatchObject({
      password_hash: 'new-hash',
      token_version: 1,
      password_changed_by: 'user-1',
      must_change_password: false,
    });
    expect(user?.password_changed_at).toBeTruthy();
    expect(user?.last_security_event_at).toBeTruthy();

    const event = (await database.query('SELECT * FROM auth_security_events WHERE id = $1', ['event-1'])).rows[0] as Record<string, unknown>;
    expect(event).toMatchObject({
      event_type: 'password_change',
      actor_user_id: 'user-1',
      target_user_id: 'user-1',
      outcome: 'success',
      request_id: 'request-1',
      metadata_json: '{}',
    });
  });

  it('rolls back the credential update when the event insert fails', async () => {
    await expect(repositories.users.changeOwnPassword({
      userId: 'user-1',
      passwordHash: 'must-not-commit',
      changedBy: 'user-1',
      event: {
        id: 'event-1',
        eventType: 'password_change',
        actorUserId: 'user-1',
        targetUserId: 'user-1',
        actorRole: 'member',
        outcome: 'success',
        requestId: 'request-2',
        metadata: {},
      },
    })).rejects.toThrow();

    const user = await repositories.users.findById('user-1');
    expect(user).toMatchObject({
      password_hash: 'new-hash',
      token_version: 1,
    });
  });

  it('rejects demotion of the last active superadmin and audits the denial', async () => {
    const result = await repositories.users.updateRoleWithAudit({
      userId: 'owner-1',
      role: 'admin',
      event: {
        id: 'event-last-superadmin',
        eventType: 'role_change',
        actorUserId: 'owner-2',
        targetUserId: 'owner-1',
        actorRole: 'superadmin',
        outcome: 'success',
        requestId: 'request-last-superadmin',
        metadata: { oldRole: 'superadmin', newRole: 'admin' },
      },
    });

    expect(result).toEqual({ ok: false, reason: 'LAST_ACTIVE_SUPERADMIN' });
    await expect(repositories.users.findById('owner-1')).resolves.toMatchObject({
      role: 'superadmin',
      token_version: 0,
    });

    const event = (await database.query('SELECT * FROM auth_security_events WHERE id = $1', ['event-last-superadmin'])).rows[0] as Record<string, unknown>;
    expect(event).toMatchObject({
      outcome: 'failure',
      reason_code: 'LAST_ACTIVE_SUPERADMIN',
    });
  });

  it('rejects deactivation of the last active superadmin and audits the denial', async () => {
    const result = await repositories.users.updateStatusWithAudit({
      userId: 'owner-1',
      status: 'rejected',
      approvedBy: 'owner-2',
      event: {
        id: 'event-last-superadmin-status',
        eventType: 'status_change',
        actorUserId: 'owner-2',
        targetUserId: 'owner-1',
        actorRole: 'superadmin',
        outcome: 'success',
        requestId: 'request-last-superadmin-status',
        metadata: { oldStatus: 'active', newStatus: 'rejected' },
      },
    });

    expect(result).toEqual({ ok: false, reason: 'LAST_ACTIVE_SUPERADMIN' });
    await expect(repositories.users.findById('owner-1')).resolves.toMatchObject({
      role: 'superadmin',
      status: 'active',
      token_version: 0,
    });
  });

  it('rejects deletion of the last active superadmin and audits the denial', async () => {
    const result = await repositories.users.deleteWithAudit({
      userId: 'owner-1',
      event: {
        id: 'event-last-superadmin-delete',
        eventType: 'user_delete',
        actorUserId: 'owner-2',
        targetUserId: 'owner-1',
        actorRole: 'superadmin',
        outcome: 'success',
        requestId: 'request-last-superadmin-delete',
        metadata: {},
      },
    });

    expect(result).toEqual({ ok: false, reason: 'LAST_ACTIVE_SUPERADMIN' });
    await expect(repositories.users.findById('owner-1')).resolves.toMatchObject({
      role: 'superadmin',
      status: 'active',
    });
  });

  it('redacts forbidden secret fields at the durable audit boundary', async () => {
    await repositories.securityEvents.append({
      id: 'event-redaction',
      eventType: 'security_test',
      actorUserId: 'owner-1',
      actorRole: 'superadmin',
      outcome: 'success',
      requestId: 'request-redaction',
      metadata: {
        reason: 'verifying redaction',
        password: 'MustNeverPersist',
        nested: {
          authorization: 'Bearer secret-token',
          apiKey: 'secret-api-key',
        },
      },
    });

    const row = (await database.query('SELECT metadata_json FROM auth_security_events WHERE id = $1', ['event-redaction'])).rows[0] as { metadata_json: string };
    expect(row.metadata_json).toContain('verifying redaction');
    expect(row.metadata_json).toContain('[REDACTED]');
    expect(row.metadata_json).not.toContain('MustNeverPersist');
    expect(row.metadata_json).not.toContain('secret-token');
    expect(row.metadata_json).not.toContain('secret-api-key');
  });

  it('lists filtered security events newest first without exposing raw JSON storage', async () => {
    await repositories.securityEvents.append({
      id: 'event-list-success',
      eventType: 'login_success',
      actorUserId: 'owner-1',
      actorRole: 'superadmin',
      outcome: 'success',
      requestId: 'request-list-success',
      metadata: { channel: 'password' },
    });
    await repositories.securityEvents.append({
      id: 'event-list-failure',
      eventType: 'login_failure',
      actorUserId: 'owner-1',
      actorRole: 'superadmin',
      outcome: 'failure',
      reasonCode: 'INVALID_CREDENTIALS',
      requestId: 'request-list-failure',
      metadata: { channel: 'password' },
    });

    const result = await repositories.securityEvents.list({
      outcome: 'failure',
      limit: 10,
      offset: 0,
    });

    expect(result.total).toBeGreaterThanOrEqual(1);
    expect(result.events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: 'event-list-failure',
        eventType: 'login_failure',
        outcome: 'failure',
        reasonCode: 'INVALID_CREDENTIALS',
        metadata: { channel: 'password' },
      }),
    ]));
    expect(result.events.some((event) => event.id === 'event-list-success')).toBe(false);
    expect(result.events[0]).not.toHaveProperty('metadata_json');
  });

  it('completes a recovery request atomically with password replacement and audit', async () => {
    const submitted = await repositories.passwordRecoveryRequests.submitForUser({
      id: 'recovery-1',
      userId: 'user-1',
      sourceIp: '203.0.113.10',
      userAgent: 'vitest-browser',
      event: {
        id: 'event-recovery-request',
        eventType: 'password_recovery_request',
        targetUserId: 'user-1',
        outcome: 'pending',
        requestId: 'public-request-1',
        metadata: {},
      },
    });

    expect(submitted).toMatchObject({
      id: 'recovery-1',
      userId: 'user-1',
      status: 'pending',
    });
    await expect(repositories.passwordRecoveryRequests.listPending()).resolves.toEqual([
      expect.objectContaining({ id: 'recovery-1', userId: 'user-1' }),
    ]);

    const completed = await repositories.passwordRecoveryRequests.completeWithPasswordReset({
      requestId: 'recovery-1',
      userId: 'user-1',
      passwordHash: 'temporary-hash',
      changedBy: 'owner-1',
      event: {
        id: 'event-recovery-completed',
        eventType: 'admin_password_reset',
        actorUserId: 'owner-1',
        targetUserId: 'user-1',
        actorRole: 'superadmin',
        outcome: 'success',
        requestId: 'admin-request-1',
        metadata: { recoveryRequestId: 'recovery-1' },
      },
    });

    expect(completed).toBe(true);
    await expect(repositories.passwordRecoveryRequests.listPending()).resolves.toEqual([]);
    await expect(repositories.users.findById('user-1')).resolves.toMatchObject({
      password_hash: 'temporary-hash',
      must_change_password: true,
      password_changed_by: 'owner-1',
    });
    expect((await database.query('SELECT status, resolved_by, resolution FROM password_recovery_requests WHERE id = $1', ['recovery-1'])).rows[0]).toMatchObject({
      status: 'completed',
      resolved_by: 'owner-1',
      resolution: 'temporary_password_issued',
    });
    expect((await database.query('SELECT event_type, outcome FROM auth_security_events WHERE id = $1', ['event-recovery-completed'])).rows[0]).toEqual({
      event_type: 'admin_password_reset',
      outcome: 'success',
    });
  });

  it('does not replace a password when the recovery request does not match the user', async () => {
    const before = await repositories.users.findById('user-1');

    const completed = await repositories.passwordRecoveryRequests.completeWithPasswordReset({
      requestId: 'missing-recovery',
      userId: 'user-1',
      passwordHash: 'must-not-commit',
      changedBy: 'owner-1',
      event: {
        id: 'event-missing-recovery',
        eventType: 'admin_password_reset',
        actorUserId: 'owner-1',
        targetUserId: 'user-1',
        actorRole: 'superadmin',
        outcome: 'success',
        requestId: 'admin-request-2',
        metadata: {},
      },
    });

    expect(completed).toBe(false);
    await expect(repositories.users.findById('user-1')).resolves.toMatchObject({
      password_hash: before?.password_hash,
      token_version: before?.token_version,
    });
    expect((await database.query('SELECT id FROM auth_security_events WHERE id = $1', ['event-missing-recovery'])).rows[0]).toBeUndefined();
  });

  it('does not resolve an ambiguous unverified email to an arbitrary account', async () => {
    await repositories.users.create({
      id: 'user-2',
      username: 'membertwo',
      passwordHash: 'old-hash-2',
      displayName: 'Member Two',
      email: 'member@example.com',
      role: 'member',
      status: 'active',
    });

    await expect(repositories.users.findByUsernameOrEmail('memberone')).resolves.toMatchObject({
      id: 'user-1',
    });
    await expect(repositories.users.findByUsernameOrEmail('member@example.com')).resolves.toBeUndefined();
  });
});
