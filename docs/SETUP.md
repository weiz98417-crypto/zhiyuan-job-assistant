# Setup Guide

## Prerequisites

- Node.js 24 recommended (matches CI; the worker bundle targets Node 20+).
- npm.
- `DEEPSEEK_API_KEY` for chat, evaluation, screenshot recognition, and custom job-page extraction.
- PostgreSQL 16+ with the `pgvector` extension (server data store; the app applies `src/lib/postgres-schema.sql` at startup).
- Redis for login rate limiting. **Login fails closed with HTTP 503 when Redis is missing**, so it is required in practice.
- A 32+ character `JWT_SECRET`, a `REDIS_URL`, and an `APP_ORIGIN` that matches the browser origin exactly (including port).

## Local Setup

```bash
git clone https://github.com/weiz98417-crypto/zhiyuan-job-assistant.git
cd zhiyuan-job-assistant
npm ci
cp .env.example .env.local
```

Edit `.env.local`; these are the values a first deployment must set:

```bash
DEEPSEEK_API_KEY=sk-...
DB_DRIVER=postgres
DATABASE_URL=postgresql://user:password@127.0.0.1:5432/zhiyuan
REDIS_URL=redis://:redis_password@127.0.0.1:6379/0
APP_ORIGIN=http://127.0.0.1:3000
JWT_SECRET=at-least-32-random-characters
AGENT_RUNTIME_MODE=worker_all
AGENT_ARTIFACT_DIR=./data/agent-artifacts
```

`APP_ORIGIN` must match the address users open in the browser (scheme, host and port). A mismatch makes login and registration POSTs fail the origin check. Without `REDIS_URL`, login returns 503 `LOGIN_SECURITY_UNAVAILABLE`.

Optional integrations:

```bash
SERPAPI_API_KEY=...
BAIDU_MAP_API_KEY=...
```

Run checks, build, and start both long-running processes:

```bash
npm run install:playwright        # Chromium for resume PDF, report PDF and job scanning
npm run doctor
npm run build                     # web
npm run build:worker              # agent worker (separate process)
APP_ORIGIN=http://127.0.0.1:3000 npx next start -p 3000
node build/agent-worker.mjs       # run in a second terminal
```

Open [http://localhost:3000](http://localhost:3000). The web process serves pages and APIs; the worker executes Agent Runs. Without the worker, chat requests stay queued.

For development only, `npm run dev` serves the web app, but the worker still has to be started separately.

## First Admin And LAN Users

1. Register the first account from `/register`.
2. The first account becomes `superadmin` automatically if there is no active privileged account.
3. Later users register as `pending`.
4. Admin approves or rejects users from `/admin/users`.

For LAN testing on Windows:

```powershell
.\start-lan.ps1
```

Give colleagues the LAN URL printed by the script. Keep `.env.local` only on the server machine.

## Screenshot OCR

JD/offer/resume screenshots use the same DeepSeek key as chat:

```bash
DEEPSEEK_API_KEY=sk-...
```

The image intake flow classifies image content before routing:

| Image content | User intent | Result |
| --- | --- | --- |
| JD | Evaluate JD | OCR then `evaluate_jd_full`. |
| Offer | Evaluate offer | OCR then `evaluate_offer`. |
| Resume | Evaluate resume | Diagnose the screenshot without a JD or automatic save. |
| Resume | Save/import resume | Ask confirmation before saving. |
| Mismatch | Example: JD request + offer image | Ask clarification. |
| Unrelated | Any | Explain image content and ask for job-search intent. |

The runtime uses `deepseek-flash` for both text and image requests. If a screenshot cannot be read, the user can paste its text in the same Agent conversation.

## Resume PDF And DOCX Extraction With PaddleOCR

Resume file import no longer uses DashScope `qwen-long` for PDF/DOC/DOCX extraction. The runtime path is:

```text
text PDF -> local pdf-parse text extraction -> DeepSeek section classification
scanned/empty/garbled PDF -> PaddleOCR -> DeepSeek section classification
DOCX -> mammoth text extraction -> clear empty-text error if unusable
legacy DOC -> clear conversion-required error unless a local converter is configured
images -> DeepSeek `deepseek-flash` vision path
```

Text PDFs need no external service. `pdf-parse`/`pdfjs-dist` are externalized in `next.config.ts`
so the pdfjs worker resolves from `node_modules` in production builds.

Scanned documents require a local PaddleOCR executable. Install it in a Python environment:

```powershell
python -m pip install -U "paddlepaddle" "paddleocr"
paddleocr --help
```

Set these variables in `.env.local` (the executable can be the `paddleocr` CLI or a wrapper script):

```powershell
PADDLEOCR_EXECUTABLE=C:\path	o\paddleocr.exe
# Optional: argument template; {input} and {output} are replaced per document.
PADDLEOCR_ARGS=ocr -i {input}
PADDLEOCR_TIMEOUT_MS=180000
```

If PaddleOCR is missing or too slow, document import returns structured error codes such as
`ocr_not_configured`, `ocr_timeout`, `ocr_failed`, `file_corrupt`, `document_text_empty`,
`document_text_garbled`, or `doc_conversion_unavailable`; it does not silently fall back to qwen-long.

Run the build guard after a production build to verify the text-PDF path:

```powershell
npm run check:document-extraction
```

## Excellent Resume Memory

Users can say things like "把这份简历保存成优秀简历". If the role is missing, the agent asks which role category to use. If the user says "保存成 AI 产品经理优秀简历", it can save directly with that explicit role.

Team sharing has an approval gate:

1. User requests team sharing.
2. Reference becomes `team_pending`.
3. Admin reviews it from `/admin/memory`.
4. Only approved `team` references can be retrieved by other users.

## PostgreSQL And pgvector

PostgreSQL is the only server data store. The application applies the additive schema
(`src/lib/postgres-schema.sql`) when it first serves an authenticated request, so a fresh
database only needs the `pgvector` extension available:

```bash
DB_DRIVER=postgres
DATABASE_URL=postgresql://user:password@127.0.0.1:5432/zhiyuan
```

Check connectivity and the cutover requirements:

```bash
npm run check:postgres
npm run check:postgres-cutover
```

Back up and restore:

```bash
npm run backup:postgres -- --output data/backups/before-upgrade.json
npm run restore:postgres -- --input data/backups/before-upgrade.json --dry-run
```

See [POSTGRES_MIGRATION.md](POSTGRES_MIGRATION.md) for backup, rollback, and excluded-table details. SQLite is no longer a supported runtime (`DB_DRIVER` accepts only `postgres`).

For hardened production authentication, follow [AUTH_SECURITY_RUNBOOK.md](AUTH_SECURITY_RUNBOOK.md) and require `npm run security:preflight` to pass before traffic is enabled.

## Embeddings

For Alibaba Cloud Bailian compatible embeddings:

```bash
MEMORY_EMBEDDING_PROVIDER=openai-compatible
MEMORY_EMBEDDING_API_URL=https://dashscope.aliyuncs.com/compatible-mode/v1/embeddings
MEMORY_EMBEDDING_MODEL=text-embedding-v4
MEMORY_EMBEDDING_DIMENSION=1536
MEMORY_EMBEDDING_API_KEY=...
```

Check provider connectivity:

```bash
npm run smoke:embedding
```

## Verification

```bash
npm run test
npm run eval:memory
npm run build
```

For TypeScript only:

```bash
npx tsc --noEmit
```

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Login spins or fails | Confirm `/api/auth/login` returns JSON and `JWT_SECRET` is set. |
| User approval returns 401 | Re-login as admin and verify token version/session cookie. |
| Screenshot OCR says format error | Confirm the uploaded file is the original image, not a tiny chat thumbnail; verify `DEEPSEEK_API_KEY`. |
| OCR rate limited | Wait and retry, or paste text/link; check provider quota. |
| Login returns 503 `LOGIN_SECURITY_UNAVAILABLE` | Set `REDIS_URL`; login rate limiting fails closed without Redis. |
| Login or register returns an origin error | `APP_ORIGIN` must equal the browser origin exactly, including scheme and port. |
| PostgreSQL routes fail | Run `npm run check:postgres` and confirm `DB_DRIVER`/`DATABASE_URL` and that `pgvector` is installed. |
| Job discovery scan fails on Aliyun/Linux | Run `npm run install:playwright`, then restart the service so the worker can launch Chromium. |
| Memory retrieval empty | Run `npm run eval:memory`; if provider-backed, run `npm run smoke:embedding`. |
