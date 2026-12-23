# DevMesh production deployment

This guide deploys the API, worker, and dashboard as separate Docker Compose services. The dashboard is served as static assets by Nginx (not Vite's development/preview server), while PostgreSQL and Redis are managed services. It intentionally does not start local databases, publish database ports, seed demo data, or expose application containers directly to the internet.

## Required infrastructure

- A Linux host with Docker Engine and the Docker Compose plugin.
- A managed PostgreSQL database with network access from the host and TLS enabled.
- A managed Redis instance compatible with BullMQ, preferably with TLS and persistence.
- Two HTTPS hostnames on the same registrable domain, for example `app.example.com` and `api.example.com`.
- A reverse proxy (Caddy, Nginx, or an equivalent managed ingress) that terminates HTTPS and routes the dashboard hostname to `127.0.0.1:4173` and the API hostname to `127.0.0.1:4000`.

A ready-to-edit Caddy example is provided at [`deploy/Caddyfile.example`](Caddyfile.example). Point both DNS records at the host, allow inbound ports 80/443, and replace the example hostnames before starting Caddy.

The dashboard and API should use sibling subdomains of the same site. The API session cookie uses `SameSite=Lax`; hosting the dashboard and API on unrelated registrable domains can prevent the browser from sending that cookie.

## Configure secrets

From the repository root:

```bash
cp deploy/production.env.example .env.production
chmod 600 .env.production
```

Edit `.env.production` and replace every example value:

- `DATABASE_URL`: production PostgreSQL connection string; retain the provider's required TLS option.
- `REDIS_URL`: production Redis connection string. Use `rediss://` when the provider requires TLS.
- `AUTH_TOKEN_SECRET`: generate a unique high-entropy value, for example with `openssl rand -base64 48`.
- `WEB_ORIGIN`: exact HTTPS dashboard origin, with no path or trailing slash.
- `TRUST_PROXY_HOPS=1`: trust the single local reverse proxy so API rate limits use the real client IP. Keep the API port bound to loopback and do not increase this value unless the proxy topology is deliberately changed.
- `VITE_API_URL`: HTTPS API origin, with no path or trailing slash.
- Notification variables: set only if real email or webhook delivery is required. Use a verified Resend sender and a high-entropy webhook secret.

Do not put provider secrets in dashboard build arguments, browser code, source control, or job payloads. The notification credentials are passed only to the worker service. Restrict database and Redis network access to the application host.

## Validate and deploy

Validate the Compose file before building:

```bash
docker compose --env-file .env.production -f docker-compose.production.yml config --quiet
```

Apply schema migrations before starting the new application version:

```bash
docker compose --env-file .env.production -f docker-compose.production.yml run --rm api npm run db:migrate:deploy
```

Build and start the services:

```bash
docker compose --env-file .env.production -f docker-compose.production.yml up -d --build
docker compose --env-file .env.production -f docker-compose.production.yml ps
```

Do not run the local demo seed command in production. The seed account is a local placeholder and does not have normal login credentials; create the first real account through the registration screen.

Configure the reverse proxy with HTTPS and forward the original host/protocol. Keep ports 4000 and 4173 bound to loopback as in the Compose file; only the reverse proxy should be internet-facing. Set the API hostname's CORS origin to the exact dashboard origin in `WEB_ORIGIN`.

## Production smoke verification

After DNS and HTTPS routing are active, run:

```bash
API_BASE_URL=https://api.example.com WEB_BASE_URL=https://app.example.com npm run smoke:production
```

The smoke check verifies API readiness (including database and Redis connectivity), dashboard reachability, and key security headers. It does not create an account, send an email, or prove that a third-party webhook receiver accepts deliveries.

Then manually verify:

1. Register a real test account and sign in/out.
2. Create and execute each supported job type; inspect results and event history.
3. Exercise retry, cancellation, dependency chains, and workflow templates.
4. Confirm metrics and historical charts load for the signed-in account.
5. If configured, send a test email and webhook to controlled destinations and confirm delivery, signature verification, idempotency, and failure/retry behavior.
6. Confirm logs contain no secrets and that the host's database backups and Redis recovery policy are enabled.

Useful operations:

```bash
docker compose --env-file .env.production -f docker-compose.production.yml logs -f api worker
docker compose --env-file .env.production -f docker-compose.production.yml restart api worker web
docker compose --env-file .env.production -f docker-compose.production.yml down
```

Back up PostgreSQL before migrations and test restore procedures. Keep the production environment file and database backups outside the repository. A successful smoke check is a deployment signal, not a substitute for ongoing monitoring, backups, alerting, and security review.
