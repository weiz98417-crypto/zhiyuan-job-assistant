import { describe, expect, it } from 'vitest';
import { execFileSync } from 'child_process';
import { createPostgresFixture } from './helpers/postgres-fixture';
import { planSoleAdminPromotion } from '../../scripts/lib/superadmin-promotion.mjs';

describe('sole administrator promotion planning', () => {
  it('promotes the one expected active administrator', () => {
    expect(planSoleAdminPromotion([
      { id: 'admin-1', username: 'admin', role: 'admin', status: 'active' },
    ], 'admin')).toEqual({ action: 'promote', userId: 'admin-1', username: 'admin' });
  });

  it('is idempotent when the expected account is already the sole superadmin', () => {
    expect(planSoleAdminPromotion([
      { id: 'admin-1', username: 'admin', role: 'superadmin', status: 'active' },
    ], 'admin')).toEqual({ action: 'noop', userId: 'admin-1', username: 'admin' });
  });

  it('refuses ambiguous privileged-account state', () => {
    expect(() => planSoleAdminPromotion([
      { id: 'admin-1', username: 'admin', role: 'admin', status: 'active' },
      { id: 'admin-2', username: 'backup', role: 'admin', status: 'active' },
    ], 'admin')).toThrow('exactly one active privileged account');
  });

  it('refuses to promote an unexpected account', () => {
    expect(() => planSoleAdminPromotion([
      { id: 'admin-1', username: 'admin', role: 'admin', status: 'active' },
    ], 'owner')).toThrow('does not match');
  });

  it('atomically promotes and audits a PostgreSQL account through the CLI', async () => {
    const fixture = await createPostgresFixture();
    const database = fixture.database;
    try {
      await database.query(`
        INSERT INTO users (id, username, password_hash, display_name, role, status) VALUES ('admin-1', 'admin', 'synthetic', 'Admin', 'admin', 'active');
      `);

      const output = execFileSync(process.execPath, [
        'scripts/promote-sole-admin.mjs',
        '--apply',
        '--driver', 'postgres',
        '--username', 'admin',
      ], { cwd: process.cwd(), encoding: 'utf8' });

      expect((await database.query('SELECT role, token_version FROM users WHERE id = $1', ['admin-1'])).rows[0])
        .toEqual({ role: 'superadmin', token_version: 1 });
      expect((await database.query('SELECT event_type, outcome, target_user_id FROM auth_security_events')).rows[0])
        .toEqual({ event_type: 'role_change', outcome: 'success', target_user_id: 'admin-1' });
      expect(output).toContain('apply: promote admin (admin-1)');
    } finally {
      await fixture.close();
    }
  });
});
