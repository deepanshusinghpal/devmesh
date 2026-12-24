# DevMesh — Portfolio Guide

## One-line summary

A JavaScript-first distributed job orchestration platform with a React dashboard, Express API, PostgreSQL persistence, Redis/BullMQ queues, and independently running workers.

## What the project demonstrates

- **Backend engineering:** REST API design, request validation, authentication, project-level authorization, persistence, and event history.
- **Distributed processing:** Redis/BullMQ queueing, independent workers, retries, cancellation, dependency scheduling, and stale-worker recovery.
- **Data modeling:** PostgreSQL and Prisma models for projects, jobs, attempts, events, and reusable workflow templates.
- **Frontend engineering:** React dashboard for job creation, workflow execution, worker health, monitoring, and execution logs.
- **Reliability:** idempotency support, bounded queue reconciliation, retry-generation safety, worker heartbeats, and dependency-failure handling.
- **Security:** scrypt password hashing, HttpOnly session cookies, origin checks, security headers, project-scoped data access, and Redis-backed rate limiting.
- **Quality:** unit tests, multi-instance API/worker integration checks, Docker builds, and browser end-to-end tests in GitHub Actions.

## Architecture at a glance

1. A user creates a job or runs a workflow from the React dashboard.
2. The Express API validates the request and persists the job in PostgreSQL through Prisma.
3. The API submits work to Redis using BullMQ.
4. A worker claims the queued job, runs its handler, and records attempts, results, and lifecycle events in PostgreSQL.
5. The dashboard reads job state, worker heartbeats, metrics, and event history through authenticated API endpoints.
6. Workflow steps are linked by dependencies; a step becomes runnable after its prerequisites complete, while a failed prerequisite cancels dependent work.

## Suggested live walkthrough

Use the local Docker Compose environment. It needs no paid hosting or third-party provider account.

1. Open the dashboard at `http://localhost:4173` and register/sign in.
2. Create a `file.process` job and show its completed result.
3. Create a `report.generate` job and show field summaries (record count, missing values, numeric statistics).
4. Create a `catalog.sync` job and show processed products and sync indexes.
5. Create a `notification.send` email job without provider credentials to demonstrate explicit failure and automatic retries. Then edit the failed job to use the `simulation` channel and manually retry it to completion.
6. Save and run a two-step workflow. Open the second job and show its prerequisite reference.
7. Demonstrate dependency failure: a failed parent job causes the dependent child job to be cancelled without an execution attempt.
8. Stop the worker, enqueue a job, restart the worker, and show the queued job completing.
9. Show Workers, Monitoring, and Execution Logs.

Do not claim that a local demo sent a real email or webhook unless a provider was configured and delivery was independently verified. Do not present local test timings or job counts as production performance benchmarks.

## Resume-ready project entry

**DevMesh — Distributed Job Orchestration Platform** | JavaScript, React, Node.js, Express, PostgreSQL, Prisma, Redis, BullMQ, Docker

- Built a distributed background-job platform with a React dashboard, REST API, PostgreSQL persistence, and Redis/BullMQ workers.
- Implemented job validation, execution history, automatic and manual retries, cancellation, idempotency support, and dependency-aware workflows.
- Added worker heartbeats and stale-job recovery, plus monitoring views for queue health, job outcomes, and execution events.
- Secured account sessions with scrypt password hashing, HttpOnly cookies, origin validation, project-scoped authorization, and Redis-backed rate limiting.
- Added automated unit, integration, Docker, and browser end-to-end checks in GitHub Actions.

Keep the bullets aligned with the exact features you can explain and demonstrate in an interview. Avoid adding throughput, scale, uptime, or latency claims unless you have repeatable benchmark evidence.

## Screenshots to capture later

Capture genuine screenshots from the running local application; do not use mockups as product evidence.

- Overview dashboard with system health and job metrics.
- Job Details showing a completed report result.
- Workflow page with a saved multi-step workflow.
- Second workflow job showing its completed dependency.
- Workers and Monitoring pages.
- Execution Logs showing queued, running, retrying, failed, and cancelled events.

Suggested folder if you add screenshots to the repository later: `docs/screenshots/`. Review screenshots for email addresses, tokens, IDs, or other personal information before publishing.

## Demo checklist

- [ ] Dashboard loads at localhost and health banner is green.
- [ ] Registration, login, and logout work.
- [ ] Each supported job type behaves as documented.
- [ ] Retry and cancellation behave as expected.
- [ ] Workflow dependencies and failed-parent cancellation are visible.
- [ ] Worker restart and monitoring are demonstrated.
- [ ] No real provider delivery is claimed unless configured and verified.
- [ ] README setup commands work from a clean checkout.
