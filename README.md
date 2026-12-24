# DevMesh

**Distributed Job Orchestration & Execution Platform**

DevMesh is a JavaScript-first monorepo for submitting, processing, retrying, and inspecting background jobs. It uses React + Vite for the dashboard, Express for the API, PostgreSQL with Prisma for durable job state, and Redis + BullMQ for queue execution.

## Current capabilities

- Persist jobs, execution attempts, results, and event history in PostgreSQL.
- Submit jobs to BullMQ and process them with a separate worker process.
- Support `file.process`, `report.generate`, `catalog.sync`, and configurable `notification.send` delivery through Resend email, signed HTTPS webhooks, or explicit simulation mode.
- Generate report field summaries with missing-value counts, distinct-value counts, and numeric min/max/average/sum statistics.
- Create jobs from the dashboard using validated JSON payloads with examples for each job type.
- Validate job inputs in the API before queueing, and edit the complete JSON payload of failed jobs before retrying.
- Retry failed jobs manually while preserving attempt history and protecting newer retry generations from stale queue executions.
- Cancel queued/retrying jobs before execution and use optional idempotency keys to avoid duplicate job creation.
- Chain jobs with dependencies; dependent jobs start only after all prerequisites complete, and downstream jobs are cancelled when a prerequisite fails.
- Save workflow templates containing 1–20 job steps and run them as sequential dependency chains from the dashboard.
- Show job details, inputs, results, attempts, and event timelines in the dashboard.
- Expose live job, queue, and worker-heartbeat metrics through the API.
- Register and sign in with password hashing and short-lived signed access tokens delivered only in HttpOnly, SameSite=Lax session cookies.
- Protect cookie-authenticated state changes with exact-origin validation and a custom request header; clear sessions through an explicit logout endpoint.
- Apply a restrictive dashboard Content Security Policy, API security headers, production HSTS, credentialed exact-origin CORS, and bounded request payloads.
- Restrict project, job, workflow, event, and job-derived metric queries to the authenticated user's projects.
- Apply Redis-backed request limits shared across API instances; requests fail closed if the limiter is unavailable.
- Recover jobs left running by a crashed worker after its heartbeat lease expires, preserving attempt history and enforcing the configured retry budget.
- Reconcile missed database-to-queue submissions with bounded, cursor-based scans.
- Browse a recent execution-event feed and inspect job status distribution from dedicated dashboard views.
- View daily completed/failed job throughput over 7, 30, or 90 days.
- Update the authenticated account display name from Settings, view session/API details, and use the built-in Help guide and recent-activity notifications.
- Display live API/database/Redis readiness in the dashboard and gate container dashboard startup on API health.
- Run unit, build, Docker-image, API, worker, and browser end-to-end checks in GitHub Actions.

## Repository layout

- `apps/web` — React + Vite dashboard
- `apps/api` — Express API and BullMQ queue producer
- `apps/worker` — BullMQ worker and job handlers
- `packages/database` — Prisma schema and generated client
- `docker-compose.yml` — Local PostgreSQL, Redis, API, worker, and dashboard services

## Architecture

```mermaid
flowchart LR
    U[Browser dashboard<br/>React + Vite] -->|HTTP / session cookie| A[Express API]
    A -->|Prisma| P[(PostgreSQL)]
    A -->|enqueue jobs| R[(Redis + BullMQ)]
    W[Worker process] -->|claim and execute| R
    W -->|persist status, attempts, results| P
    A -->|health, jobs, metrics, events| U
```

PostgreSQL is the durable source of job state and history. Redis/BullMQ distributes work to worker processes. The worker records attempts and results back to PostgreSQL, while the dashboard reads authenticated project-scoped data from the API.

## Prerequisites

- Node.js 22 (the CI pipeline uses Node.js 22)
- npm
- Docker Desktop with Docker Compose

## Run locally with Docker Compose (recommended)

This is the simplest way to run the complete application. It does not require a hosted database, a paid plan, a custom domain, or third-party notification credentials.

From the repository root:

```bash
docker compose --profile app up --build -d
docker compose --profile app ps
```

Open the dashboard at **http://localhost:4173**. The API health endpoint is **http://localhost:4000/health**.

Useful commands:

```bash
docker compose --profile app logs -f api worker
docker compose --profile app stop worker
docker compose --profile app start worker
docker compose --profile app down
```

The named PostgreSQL and Redis volumes are preserved by `down`. Use `docker compose --profile app down -v` only when you intentionally want to delete local data. Compose binds published ports to loopback, so the local development services are not exposed to other machines by default.

The Compose setup applies database migrations and seeds local demo data before starting the application. Its default credentials and authentication secret are for local development only; do not reuse them for a shared or public deployment.

## Run locally without the full application profile

For development with separate terminals, start PostgreSQL and Redis first:

```bash
docker compose up -d postgres redis
npm ci
cp .env.example .env
npm run db:generate
npm run db:migrate
npm run db:seed
npm test
npm run build
```

Then start the API, worker, and dashboard in separate terminals:

```bash
npm run dev:api
npm run dev:worker
npm run dev:web
```

The dashboard is available at `http://localhost:5173`, the API at `http://localhost:4000`, and the API health check at `http://localhost:4000/health`. The example database URL uses host port `5433`, matching the Compose PostgreSQL port mapping.

## API overview

| Method | Endpoint | Purpose |
| --- | --- | --- |
| GET | `/health` | Check PostgreSQL and Redis connectivity |
| POST | `/api/v1/auth/register` | Create an account and its first project |
| POST | `/api/v1/auth/login` | Sign in and set an HttpOnly session cookie |
| POST | `/api/v1/auth/logout` | Clear the current session cookie |
| GET | `/api/v1/auth/me` | Return the current authenticated account |
| GET | `/api/v1/jobs` | List recent persisted jobs |
| GET | `/api/v1/jobs/:id` | Inspect a job, attempts, and event history |
| POST | `/api/v1/jobs` | Validate, persist, and enqueue a job |
| PATCH | `/api/v1/jobs/:id/input` | Update input for a failed job before retry |
| POST | `/api/v1/jobs/:id/retry` | Queue a new manual retry generation |
| POST | `/api/v1/jobs/:id/cancel` | Cancel a queued or retrying job before execution |
| GET | `/api/v1/metrics` | Read job outcome, duration, queue, and worker metrics |
| GET | `/api/v1/metrics/history?days=7` | Read daily completed/failed counts for 7–90 days |
| PATCH | `/api/v1/auth/profile` | Update the authenticated account display name |
| GET | `/api/v1/events?limit=50` | List recent execution events |
| GET | `/api/v1/workflows?projectId=...` | List workflow templates for a project |
| POST | `/api/v1/workflows` | Save a validated workflow template |
| POST | `/api/v1/workflows/:id/run` | Run a template as dependent jobs |

## Notifications

`notification.send` supports Resend email and signed HTTPS webhook delivery when worker credentials are configured. The `simulation` channel is intended for local no-send tests and does not contact external services.

Optional worker environment variables:

- `RESEND_API_KEY` — Resend API key.
- `NOTIFICATION_FROM_EMAIL` — verified sender address.
- `NOTIFICATION_WEBHOOK_URL` — HTTPS webhook destination.
- `NOTIFICATION_WEBHOOK_SECRET` — high-entropy HMAC signing secret.
- `NOTIFICATION_TIMEOUT_MS` — provider request timeout (default 10 seconds).

Keep provider credentials in environment variables or a deployment secrets manager, never in dashboard payloads or source control. Without provider credentials, real delivery fails explicitly and follows the normal retry/failure lifecycle; it is not silently reported as delivered.

## Security notes

- Passwords are hashed with scrypt and a random salt; password hashes are never returned by the API.
- Session credentials are delivered in HttpOnly, SameSite=Lax cookies and are not stored in browser storage. Production cookies are Secure and expire after eight hours.
- Unsafe cookie-authenticated requests must include the configured web Origin and `X-DevMesh-Request: 1`.
- API rate limits use atomic Redis counters shared across API replicas. If Redis cannot enforce a limit, the API returns `503` rather than bypassing protection.
- Project and job data endpoints enforce project ownership. Infrastructure queue and worker counts are shared system metrics.
- Worker crash recovery waits for the heartbeat lease to expire before re-queuing a stale RUNNING job. The interrupted attempt is recorded, and exhausted jobs fail with dependent jobs cancelled.
- The local Compose fallback secret and default development configuration are not production credentials. For production, use a unique random `AUTH_TOKEN_SECRET` of at least 32 bytes, production database credentials, HTTPS, and an exact `WEB_ORIGIN`.

## Testing and CI

Run local checks:

```bash
npm test
npm run build
```

GitHub Actions additionally validates Docker Compose configurations, builds the API/worker/dashboard images, runs API and worker integration checks against PostgreSQL and Redis (including multi-instance scenarios), and runs Chromium browser end-to-end checks against the deployment and local Compose images. See [the CI workflow](.github/workflows/ci.yml).

## Optional hosted deployment

A hosted deployment is not required to run, test, or demonstrate the project locally. The recommended portfolio demo is the local Docker Compose setup above plus this public source repository.

An optional Railway configuration is included in [deploy/RAILWAY.md](deploy/RAILWAY.md), and a self-managed production Docker deployment is documented in [deploy/PRODUCTION.md](deploy/PRODUCTION.md). These are deployment paths only—not project prerequisites. Hosting providers may change their free tiers or require payment details; do not enable a paid service unless you independently choose to do so.

## Portfolio notes

See [docs/PORTFOLIO.md](docs/PORTFOLIO.md) for a concise architecture explanation, demo walkthrough, and resume-ready project summary.
