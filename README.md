# DevMesh

**Distributed Job Orchestration & Execution Platform**

DevMesh is a JavaScript-first monorepo for submitting, processing, retrying, and inspecting background jobs. It uses React + Vite for the dashboard, Express for the API, PostgreSQL with Prisma for durable job state, and Redis + BullMQ for queue execution.

## Current capabilities

- Persist jobs, execution attempts, results, and event history in PostgreSQL.
- Submit jobs to BullMQ and process them with a separate worker process.
- Support `file.process`, `report.generate`, `catalog.sync`, and configurable `notification.send` delivery through Resend email, signed HTTPS webhooks, or explicit simulation mode.
- Generate report field summaries with missing-value counts, distinct-value counts, and numeric min/max/average/sum statistics.
- Create jobs from the dashboard using a validated JSON payload with examples for each job type.
- Validate job inputs in the API before queueing, and edit the complete JSON payload of failed jobs before retrying.
- Run dependency-free unit tests for authentication, security headers, request limits, dependency readiness, retry-generation safety, job payload validation, and report summary calculations.
- Retry failed jobs manually while preserving attempt history and protecting newer retry generations from stale queue executions. Every queue message carries its generation; legacy messages without generation metadata are treated as generation `0` and cannot claim a later retry.
- Cancel queued/retrying jobs before execution and use optional idempotency keys to avoid duplicate job creation.
- Chain jobs with dependencies; dependent jobs start only after all prerequisites complete, and downstream jobs are cancelled when a prerequisite fails.
- Save workflow templates containing 1–20 job steps and run them as sequential dependency chains from the dashboard.
- Show job details, inputs, results, attempts, and the event timeline in the dashboard.
- Expose live job, queue, and worker-heartbeat metrics through the API.
- Register and sign in with password hashing and short-lived signed access tokens delivered only in HttpOnly, SameSite=Lax session cookies.
- Protect cookie-authenticated state changes with exact-origin validation and a custom request header; clear sessions through an explicit logout endpoint.
- Apply a restrictive dashboard Content Security Policy, API security headers, production HSTS, credentialed exact-origin CORS, and bounded request payloads.
- Restrict project, job, workflow, event, and job-derived metric queries to the authenticated user's projects.
- Apply baseline security headers and Redis-backed request limits shared across API instances; requests fail closed if the limiter is unavailable.
- Recover jobs left running by a crashed worker after its heartbeat lease expires, preserving attempt history and enforcing the configured retry budget.
- Reconcile missed database-to-queue submissions with bounded, cursor-based scans so large queues make progress without unbounded work in one worker cycle.
- Browse a recent execution-event feed and inspect job status distribution from dedicated dashboard views.
- View daily completed/failed job throughput over 7, 30, or 90 days, with project-owner-scoped historical metrics.
- Update the authenticated account display name from Settings, view session/API details, and use the built-in Help guide and recent-activity notifications.
- Display live API/database/Redis readiness in the dashboard and gate the container dashboard startup on API health.
- Run unit, build, Docker-image, API, and worker integration checks in GitHub Actions; integration coverage starts two API instances and two worker instances to verify shared rate limits and duplicate-execution protection.

## Repository layout

- `apps/web` — React + Vite dashboard
- `apps/api` — Express API and BullMQ queue producer
- `apps/worker` — BullMQ worker and job handlers
- `packages/database` — Prisma schema and generated client
- `docker-compose.yml` — Local PostgreSQL and Redis services

## Prerequisites

- Node.js 22 (Node.js 20.19+ may also work with the current Vite release)
- npm
- Docker Desktop with Docker Compose

## Run locally

Run these commands from the repository root.

### 1. Start PostgreSQL and Redis

```bash
docker compose up -d postgres redis
```

### 2. Install dependencies and configure environment

```bash
npm ci
cp .env.example .env
```

The example database URL uses host port `5433`, matching `docker-compose.yml`. Set `DATABASE_URL`, `REDIS_URL`, `API_PORT`, `VITE_API_URL`, `WEB_ORIGIN`, and `AUTH_TOKEN_SECRET` in `.env` as needed. Generate a strong secret for `AUTH_TOKEN_SECRET` before using the app outside local development. Keep secrets out of Git. The seed command creates a local demo owner and project so the dashboard can create jobs without a hard-coded database ID.

### 3. Generate Prisma Client and apply migrations

```bash
npm run db:generate
npm run db:migrate
npm run db:seed
```

### 4. Run tests and build

```bash
npm test
npm run build
```

### 5. Start the services

Use separate terminals from the repository root:

```bash
npm run dev:api
```

```bash
npm run dev:worker
```

```bash
npm run dev:web
```

The dashboard is available at `http://localhost:5173`, the API at `http://localhost:4000`, and the API health check at `http://localhost:4000/health`.

## Run the complete stack with Docker Compose

This starts PostgreSQL, Redis, runs database migrations and local seed data, then starts the API, worker, and dashboard.

```bash
docker compose --profile app up --build -d
docker compose ps
```

Open the dashboard at `http://localhost:4173`. The API is available at `http://localhost:4000`. Compose publishes the web, API, PostgreSQL, and Redis ports on loopback only, so other machines cannot reach these local development services by default.

Useful commands:

```bash
docker compose --profile app logs -f api worker
docker compose --profile app down
```

The named database and Redis volumes are preserved by `down`. Use `docker compose --profile app down -v` only when you intentionally want to delete local data. The default Compose credentials are for local development only; change them and add authentication before any shared or public deployment.

## API overview

| Method | Endpoint | Purpose |
| --- | --- | --- |
| GET | `/health` | Check PostgreSQL and Redis connectivity (public readiness check) |
| POST | `/api/v1/auth/register` | Create an account and its first project |
| POST | `/api/v1/auth/login` | Sign in and set an HttpOnly session cookie |
| POST | `/api/v1/auth/logout` | Clear the current session cookie |
| GET | `/api/v1/auth/me` | Return the current authenticated account |
| GET | `/api/v1/jobs` | List recent persisted jobs |
| GET | `/api/v1/jobs/:id` | Inspect a job, its attempts, and event history |
| POST | `/api/v1/jobs` | Validate, persist, and enqueue a job (optional `dependsOn` and `idempotencyKey`) |
| PATCH | `/api/v1/jobs/:id/input` | Update input for a failed job before retry |
| POST | `/api/v1/jobs/:id/retry` | Queue a new manual retry generation |
| POST | `/api/v1/jobs/:id/cancel` | Cancel a queued or retrying job before execution |
| GET | `/api/v1/metrics` | Read job outcome, duration, queue, and worker metrics |
| GET | `/api/v1/metrics/history?days=7` | Read daily completed/failed job counts for 7–90 days |
| PATCH | `/api/v1/auth/profile` | Update the authenticated account display name |
| GET | `/api/v1/events?limit=50` | List recent execution events (limit 1–100) |
| GET | `/api/v1/workflows?projectId=...` | List workflow templates for a project |
| POST | `/api/v1/workflows` | Save a validated workflow template |
| POST | `/api/v1/workflows/:id/run` | Run a template as a sequence of dependent jobs |

## Important notes

- `notification.send` supports real Resend email and signed HTTPS webhook delivery when the worker provider credentials are configured. The `simulation` channel is available for intentional local testing and does not contact external services.
- Worker availability is based on short-lived Redis heartbeats; the dashboard reports workers that have checked in recently.
- All `/api/v1` routes except registration, login, and logout require an authenticated session. The dashboard receives an HttpOnly, SameSite=Lax cookie that JavaScript cannot read; the cookie is Secure in production and expires after eight hours. Unsafe cookie-authenticated requests must include the configured web Origin and `X-DevMesh-Request: 1`. The health check remains public so container orchestration can verify readiness.
- Passwords are hashed with scrypt and a random salt; the API never returns password hashes.
- API rate limits use atomic Redis counters and are shared across API replicas. If Redis cannot enforce a limit, the API returns `503` rather than bypassing request protection.
- Worker crash recovery waits for the worker heartbeat lease to expire before re-queuing a stale `RUNNING` job. The interrupted attempt is recorded as failed; jobs that have exhausted their configured attempts are failed and their dependent jobs are cancelled.
- Queue reconciliation scans at most 1,000 queued jobs per worker cycle, resumes from a cursor on the next cycle, and uses deterministic queue IDs to make repeated submissions idempotent.
- Project and job data endpoints enforce project ownership. Infrastructure queue and worker counts remain shared system metrics.
- The Compose fallback `AUTH_TOKEN_SECRET` and default `NODE_ENV=development` are for local development only. The API refuses the known local/example secrets when `NODE_ENV=production`. Before any shared or public deployment, set `NODE_ENV=production`, set `AUTH_TOKEN_SECRET` to a strong random value of at least 32 bytes, replace all local database credentials, configure HTTPS, and review rate limiting for your hosting topology.
- Session credentials are not exposed to JavaScript or stored in browser storage. The dashboard CSP restricts script execution and outbound connections to the configured API origin. Keep the dashboard and API on HTTPS in production, set `WEB_ORIGIN` to the exact dashboard origin, and configure `VITE_API_URL` to the API origin.
- The local seed creates a placeholder account with no login support. It remains separate from accounts created through registration.
- The live metrics endpoint reports lifetime job totals and the last 24 hours of completed/failed outcomes. The historical metrics endpoint derives daily completed/failed counts from persisted job completion timestamps; it does not add a separate time-series table.

## Public live demo (no custom domain required)

DevMesh includes a single-origin Railway deployment option that serves the React dashboard and API from one HTTPS service while running the BullMQ worker alongside it. This keeps the HttpOnly SameSite=Lax session cookie same-origin and avoids buying a domain. See [`deploy/RAILWAY.md`](deploy/RAILWAY.md) for setup, service variables, free-tier limits, and deployment verification.

## Production deployment

See [`deploy/PRODUCTION.md`](deploy/PRODUCTION.md) for the production Docker Compose setup, managed PostgreSQL/Redis configuration, HTTPS routing, migrations, and deployment checklist. After deployment, run `API_BASE_URL=https://api.example.com WEB_BASE_URL=https://app.example.com npm run smoke:production` to verify readiness and security headers.

## External notifications (Phase 5)

Configure the following values in the worker environment (or your deployment secrets manager), not in dashboard payloads or source control:

- `RESEND_API_KEY`: Resend API key for outbound email.
- `NOTIFICATION_FROM_EMAIL`: verified sender address, e.g. `DevMesh <notifications@your-domain.example>`.
- `NOTIFICATION_WEBHOOK_URL`: HTTPS endpoint for webhook notifications.
- `NOTIFICATION_WEBHOOK_SECRET`: high-entropy secret used to sign webhook requests.
- `NOTIFICATION_TIMEOUT_MS`: provider request timeout (default 10 seconds).

Example email job payload:
```json
{ "channel": "email", "to": "recipient@example.com", "subject": "Job finished", "message": "Your report is ready." }
```

Example webhook job payload:
```json
{ "channel": "webhook", "message": "Job finished", "data": { "jobId": "..." } }
```

Webhook requests include `Idempotency-Key`, `X-DevMesh-Timestamp`, and `X-DevMesh-Signature: sha256=...`. The signature is HMAC-SHA256 over `timestamp.body`; receivers should verify it using the shared secret and reject timestamps outside a short replay window. Use `channel: "simulation"` only when intentionally testing without external delivery. Without provider credentials, real delivery fails explicitly and follows the normal job retry/failure lifecycle; it is never silently reported as delivered.
