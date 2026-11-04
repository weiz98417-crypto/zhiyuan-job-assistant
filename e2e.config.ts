import type { E2EConfig } from 'e2e';
import { web } from '@e2e-dev/web';

const externalUrl = process.env.E2E_BASE_URL;

export default {
  tests: 'tests/**/*.e2e.ts',
  workers: 1,
  launchTimeout: 120_000,
  reporters: ['list', 'junit', 'markdown'],
  targets: [{
    name: 'chromium',
    engine: web({ locale: 'zh-CN', timezoneId: 'Asia/Shanghai' }),
    app: {
      url: externalUrl ?? 'http://127.0.0.1:0',
      ...(externalUrl ? {} : {
        readyUrl: 'http://127.0.0.1:{port}/login',
        command: {
          executable: process.execPath,
          args: ['node_modules/next/dist/bin/next', 'dev', '--hostname', '127.0.0.1', '--port', '{port}'],
          startupTimeout: 120_000,
          log: '.e2e/logs/app.log',
        },
      }),
    },
  }],
} satisfies E2EConfig;
