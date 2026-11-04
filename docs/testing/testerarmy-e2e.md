# TesterArmy e2e

This project uses `e2e` 0.19.0 and `@e2e-dev/web` 0.14.0 for browser tests.
Node.js must be 24.8 or newer, or 22.22.3 or newer on Node.js 22.

## Run locally

```powershell
npm install
npx e2e-web install chromium
npm run test:e2e
```

The runner starts Next.js on a free loopback port, waits for `/login`, runs
the tests, and shuts down its server. Stop other Next.js development servers
for this checkout before running: Next.js shares the `.next/dev` lock.
The initial suite checks the login form, empty submission validation, and
the password recovery link. It does not require model keys or a test account.

To use an already running application:

```powershell
$env:E2E_BASE_URL = 'http://localhost:3000'
npm run test:e2e
Remove-Item Env:E2E_BASE_URL
```

## Reports and authoring

Tests live in `tests/**/*.e2e.ts`. The config is `e2e.config.ts`.
Reports are written to `.e2e/report.json`, `.e2e/junit.xml`, and
`.e2e/summary.md`. Failures retain traces under `.e2e/results/`; application
output is `.e2e/logs/app.log`. Generated output and saved sessions are ignored
by Git.

The bundled authoring skill is installed at `.agents/skills/e2e`; Claude Code
uses a directory junction to the same skill. `.mcp.json` and
`.cursor/mcp.json` register `npx e2e mcp` for supported clients. Codex can use
the skill and CLI directly; these JSON files do not register a Codex MCP
server automatically.

```powershell
npx e2e guide setup
npx e2e guide writing-tests
npx e2e guide debugging
```

Natural-language `agent.act()` and `agent.assert()` steps require a model
configured under `agents`. Follow `npx e2e guide setup` to choose a provider
or subscription. Keep keys in environment variables and test passwords in
the framework's `credentials` configuration.

The existing `npm run e2e:agent` and Vitest regressions remain separate suites.
Installing this framework does not add CI or deploy the application.
