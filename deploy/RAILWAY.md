# Railway live demo deployment

This deployment keeps the dashboard, API, and BullMQ worker in one application service. PostgreSQL and Redis run as two additional Railway services. The dashboard calls the API through relative same-origin URLs, so the HttpOnly `SameSite=Lax` session cookie works without a custom domain or cross-site cookie exceptions.

## Railway project layout

Create one Railway project with exactly these three services:

1. **DevMesh app** — this repository, built with `Dockerfile.railway`. It serves the dashboard, runs the Express API, and starts the BullMQ worker.
2. **PostgreSQL** — Railway's PostgreSQL service.
3. **Redis** — Railway's Redis service, used by BullMQ and shared API rate limits.

The app service exposes one public HTTPS domain, such as `devmesh-production.up.railway.app`. No domain purchase or DNS changes are required. Name the database services `Postgres` and `Redis` so the reference variables below resolve exactly as written.

## Connect and configure the repository

1. Connect your Railway account and GitHub repository.
2. Create a new project and add database services named exactly **Postgres** and **Redis**. Keep both databases on Railway's private network; do not generate public database domains.
3. Add this repository as the **DevMesh app** service.
4. In the app service's Build settings, select the repository root and set the Dockerfile path to `Dockerfile.railway`.
5. Add these app-service variables:

| Variable | Value |
| --- | --- |
| `NODE_ENV` | `production` |
| `SERVE_DASHBOARD` | `true` |
| `TRUST_PROXY_HOPS` | `1` |
| `AUTH_TOKEN_SECRET` | A unique random secret (at least 32 bytes) |
| `DATABASE_URL` | `${{Postgres.DATABASE_URL}}` |
| `REDIS_URL` | `${{Redis.REDIS_URL}}` |

Generate the auth secret locally with `openssl rand -base64 48` and paste it directly into Railway's secret variable field. Never commit it or send it in chat. The app automatically uses Railway's `PORT` and derives its allowed web origin from `RAILWAY_PUBLIC_DOMAIN`; no separate `WEB_ORIGIN` or `VITE_API_URL` is needed.

6. Set the app service healthcheck path to `/health`, then deploy once. The startup script applies Prisma migrations, then starts the API and worker.
7. After the first deployment is available, generate a Railway public domain for the **DevMesh app** service under Settings → Networking → Public Networking. Railway supplies HTTPS and a `*.up.railway.app` hostname. Redeploy or restart the app service so its `RAILWAY_PUBLIC_DOMAIN` value is loaded and used as the exact allowed web origin.
8. Open the generated HTTPS domain and register a real demo account. The local seed account is not a public demo login.

## Verify the public demo

After the deployment becomes healthy:

- Open the generated Railway HTTPS domain.
- Register and sign in.
- Confirm the system banner reports API, PostgreSQL, and Redis as healthy.
- Create a `file.process` job and confirm it completes.
- Check worker metrics, job details, event history, retry, and workflow behavior.
- Sign out and sign back in to verify the session cookie.

The `/health` endpoint checks PostgreSQL and Redis. The worker publishes a heartbeat that the dashboard uses to show live worker status.

## Free-tier and cost notes

Railway's Free plan currently includes $5 of monthly usage credit, no credit card requirement, and up to three services. That fits the three-service layout above. However, the worker must remain active to process jobs and publish heartbeats; a continuously running worker can consume the monthly credit. When the credit is exhausted, services stop until the next billing cycle. The free tier is suitable for a demo trial, but it does not guarantee an always-on resume link.

For a dependable always-available public demo, review Railway's current usage in the dashboard before enabling a paid plan. Do not upgrade or authorize charges without the account owner's approval. See [Railway Free Plan](https://docs.railway.com/pricing/free-plan) and [Railway Pricing](https://docs.railway.com/pricing).

## Local development remains unchanged

This deployment path does not replace the local Docker Compose setup. For local development, continue using the root README and `docker compose --profile app up --build -d`.
