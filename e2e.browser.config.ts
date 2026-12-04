import type { E2EConfig } from 'e2e';
import { web } from '@e2e-dev/web';

const cdpEndpoint = process.env.E2E_CDP_ENDPOINT;
const hasCredentials = Boolean(process.env.E2E_USER_ADMIN_USERNAME && process.env.E2E_USER_FRESH_USERNAME);
const credentialConfig = hasCredentials ? {
  admin: {
    username: process.env.E2E_USER_ADMIN_USERNAME ?? '',
    password: process.env.E2E_USER_ADMIN_PASSWORD ?? '',
  },
  fresh: {
    username: process.env.E2E_USER_FRESH_USERNAME ?? '',
    password: process.env.E2E_USER_FRESH_PASSWORD ?? '',
  },
  ...(process.env.E2E_USER_PGF1_USERNAME ? {
    pgF1: {
      username: process.env.E2E_USER_PGF1_USERNAME,
      password: process.env.E2E_USER_PGF1_PASSWORD ?? '',
    },
  } : {}),
  ...(process.env.E2E_USER_PGF0_USERNAME ? {
    pgF0: {
      username: process.env.E2E_USER_PGF0_USERNAME,
      password: process.env.E2E_USER_PGF0_PASSWORD ?? '',
    },
  } : {}),
  ...(process.env.E2E_USER_AUTHADMIN_USERNAME ? {
    authAdmin: {
      username: process.env.E2E_USER_AUTHADMIN_USERNAME,
      password: process.env.E2E_USER_AUTHADMIN_PASSWORD ?? '',
    },
  } : {}),
  ...(process.env.E2E_USER_AUTHMEMBER_USERNAME ? {
    authMember: {
      username: process.env.E2E_USER_AUTHMEMBER_USERNAME,
      password: process.env.E2E_USER_AUTHMEMBER_PASSWORD ?? '',
    },
  } : {}),
  ...(process.env.E2E_USER_AUTHPENDING_USERNAME ? {
    authPending: {
      username: process.env.E2E_USER_AUTHPENDING_USERNAME,
      password: process.env.E2E_USER_AUTHPENDING_PASSWORD ?? '',
    },
  } : {}),
  ...(process.env.E2E_USER_AUTHREJECTED_USERNAME ? {
    authRejected: {
      username: process.env.E2E_USER_AUTHREJECTED_USERNAME,
      password: process.env.E2E_USER_AUTHREJECTED_PASSWORD ?? '',
    },
  } : {}),
  ...(process.env.E2E_USER_AUTHDISABLED_USERNAME ? {
    authDisabled: {
      username: process.env.E2E_USER_AUTHDISABLED_USERNAME,
      password: process.env.E2E_USER_AUTHDISABLED_PASSWORD ?? '',
    },
  } : {}),
  ...(process.env.E2E_USER_AUTHFORCED_USERNAME ? {
    authForced: {
      username: process.env.E2E_USER_AUTHFORCED_USERNAME,
      password: process.env.E2E_USER_AUTHFORCED_PASSWORD ?? '',
    },
  } : {}),
  ...(process.env.E2E_USER_AUTHRESET_USERNAME ? {
    authReset: {
      username: process.env.E2E_USER_AUTHRESET_USERNAME,
      password: process.env.E2E_USER_AUTHRESET_PASSWORD ?? '',
    },
  } : {}),
  ...(process.env.E2E_USER_PGF1R_USERNAME ? {
    pgF1R: {
      username: process.env.E2E_USER_PGF1R_USERNAME,
      password: process.env.E2E_USER_PGF1R_PASSWORD ?? '',
    },
  } : {}),
  ...(process.env.E2E_USER_PGF1I_USERNAME ? {
    pgF1I: {
      username: process.env.E2E_USER_PGF1I_USERNAME,
      password: process.env.E2E_USER_PGF1I_PASSWORD ?? '',
    },
  } : {}),
} : undefined;

export default {
  tests: 'tests/browser/**/*.e2e.ts',
  workers: 1,
  retries: 0,
  timeout: 180_000,
  output: '.private/full-browser-20261130/results',
  reporters: ['list', 'junit', 'markdown'],
  ...(credentialConfig ? { credentials: credentialConfig } : {}),
  targets: [{
    name: 'chromium',
    engine: web({
      locale: 'zh-CN',
      timezoneId: 'Asia/Shanghai',
      ...(cdpEndpoint ? { connect: { cdpEndpoint: () => cdpEndpoint } } : {}),
    }),
    app: { url: process.env.E2E_BASE_URL ?? 'http://127.0.0.1:38085' },
  }],
} satisfies E2EConfig;
