import { defineConfig } from 'vitest/config';
import path from 'path';

export default defineConfig({
  esbuild: {
    jsx: 'automatic',
  },
  test: {
    environment: 'node',
    include: ['src/__tests__/**/*.test.ts', 'src/__tests__/**/*.test.tsx'],
    testTimeout: 10000,
    // 多个 Postgres 夹具并行时会互相争抢一次性测试库的连接，全量跑会出现与代码无关的偶发失败。
    // 与 0.14.0 发布时的做法一致：forks + 单 Worker，稳定优先。
    pool: 'forks',
    fileParallelism: false,
    maxWorkers: 1,
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
    },
  },
});
