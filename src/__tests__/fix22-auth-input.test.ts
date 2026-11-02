import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const auth = vi.hoisted(() => ({
  comparePassword: vi.fn(),
  getCurrentUser: vi.fn(),
  verifyTokenVersion: vi.fn(),
  hashPassword: vi.fn(),
  signToken: vi.fn(),
}));
const users = vi.hoisted(() => ({
  findByUsername: vi.fn(),
  findById: vi.fn(),
}));
const limiter = vi.hoisted(() => ({
  beforeAttempt: vi.fn(),
  recordFailure: vi.fn(),
  recordSuccess: vi.fn(),
}));

vi.mock('@/lib/auth', () => auth);
vi.mock('@/lib/auth-cookie', () => ({ shouldUseSecureAuthCookie: () => false }));
vi.mock('@/lib/data-repositories', () => ({
  getDataRepositories: () => ({
    assertReady: vi.fn(),
    users,
    securityEvents: { append: vi.fn() },
  }),
}));
vi.mock('@/lib/security/login-rate-limit', () => ({
  getLoginRateLimiter: () => limiter,
  LoginRateLimitUnavailableError: class extends Error {},
}));
vi.mock('@/lib/security/request-identity', () => ({ getTrustedSourceIp: () => '203.0.113.20' }));
vi.mock('@/lib/security/auth-security-monitor', () => ({ recordAuthSecuritySubsystemFailure: vi.fn() }));
vi.mock('@/lib/security/password-policy', () => ({ validatePassword: () => ({ ok: true }) }));
vi.mock('@/lib/security/security-alerts', () => ({ sendSecurityAlert: vi.fn() }));

import { POST as login } from '@/app/api/auth/login/route';
import { POST as changePassword } from '@/app/api/auth/password/change/route';

function request(path: string, body: string) {
  return new NextRequest(`https://example.test${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
  });
}

describe('FIX-22 authentication input boundary', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    limiter.beforeAttempt.mockResolvedValue({ allowed: true });
    limiter.recordFailure.mockResolvedValue(undefined);
    limiter.recordSuccess.mockResolvedValue(undefined);
    auth.getCurrentUser.mockResolvedValue({ userId: 'user-1', username: 'member', role: 'member', tokenVersion: 0 });
    auth.verifyTokenVersion.mockResolvedValue(undefined);
  });

  it.each(['null', '[]', '{', '{"username":[]}', '{"username":"member","password":{}}'])
    ('returns 400 for malformed login JSON body %s', async body => {
      const response = await login(request('/api/auth/login', body));
      expect(response.status).toBe(400);
      expect(users.findByUsername).not.toHaveBeenCalled();
    });

  it.each(['null', '[]', '{', '{"currentPassword":[]}', '{"currentPassword":"old","newPassword":{}}'])
    ('returns 400 for malformed password change JSON body %s', async body => {
      const response = await changePassword(request('/api/auth/password/change', body));
      expect(response.status).toBe(400);
      expect(auth.verifyTokenVersion).toHaveBeenCalledOnce();
      expect(users.findById).not.toHaveBeenCalled();
    });

  it('rejects a revoked password-change token before reading credentials', async () => {
    auth.verifyTokenVersion.mockRejectedValueOnce(new Error('Token has been revoked'));
    const response = await changePassword(request('/api/auth/password/change', JSON.stringify({
      currentPassword: 'old',
      newPassword: 'new-password-value',
    })));
    expect(response.status).toBe(401);
    expect(users.findById).not.toHaveBeenCalled();
  });
});
