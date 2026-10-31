# ReachInbox Email Scheduler

Production-oriented email scheduling demo built with Express, BullMQ, PostgreSQL, Redis, Elasticsearch, Ethereal SMTP, and React.

## Quick start

1. Copy `backend/.env.example` to `backend/.env` and set your PostgreSQL and Redis URLs.
2. `docker compose up -d`
3. `npm install`
4. `npm run migrate -w backend`
5. `npm run dev`

The API runs on `http://localhost:4000`; the dashboard runs on `http://localhost:5173`.

After signing in, the live BullMQ dashboard is available at `http://localhost:4000/admin/queues`. It is protected by the same session authentication as the application and shows waiting, delayed, active, completed, and failed jobs.

The application has a deliberately useful local mode: when Google OAuth is not configured, `/auth/dev-login` provides a demo user. Configure Google and Slack credentials to enable their real OAuth flows. Ethereal credentials can be generated with `nodemailer.createTestAccount()` by setting `ETHEREAL_AUTO_CREATE=true`.

## Production deployment

Build and run the production containers on a Docker host:

1. Create `backend/.env` from `backend/.env.example` and set production OAuth, session, SMTP, and Elasticsearch values.
2. Set `POSTGRES_PASSWORD`, `FRONTEND_URL`, and `VITE_API_URL` in the deployment environment. `VITE_API_URL` must be the public HTTPS API origin because it is compiled into the frontend image.
3. Run `docker compose -f docker-compose.prod.yml up -d --build`.
4. Verify `https://your-frontend-host/health` and `https://your-api-host/health`.

The production compose file keeps PostgreSQL, Redis, and Elasticsearch off the public interface, persists PostgreSQL data in a named volume, applies migrations during backend startup, and restarts application services automatically. Put TLS and a domain in front of the frontend and API (for example with a cloud load balancer or reverse proxy); do not expose the development compose ports publicly.

Run the end-to-end smoke test after deployment:

```bash
E2E_API_URL=https://your-api-domain.com \
E2E_FRONTEND_URL=https://your-frontend-domain.com \
npm run e2e:smoke
```

On Windows PowerShell:

```powershell
$env:E2E_API_URL="https://your-api-domain.com"
$env:E2E_FRONTEND_URL="https://your-frontend-domain.com"
npm run e2e:smoke
```

The smoke test uses the configured demo-login path by default, verifies both health endpoints, authenticates, loads an active sender, schedules one email one hour in the future, checks its persisted status and queue metrics, and logs out. It does not wait for or send that test email. For a hosted environment where demo login is disabled, set `E2E_LOGIN_PATH` to an approved test-login endpoint or run the same checks after completing Google OAuth manually in the browser.

## Production OAuth configuration

For a hosted deployment, set `NODE_ENV=production`, use a long random `SESSION_SECRET`, and configure these exact HTTPS callback URLs in the provider consoles:

- Google authorized redirect URI: `https://your-api-domain.com/auth/google/callback`
- Slack redirect URI: `https://your-api-domain.com/auth/slack/callback`
- `FRONTEND_URL=https://your-frontend-domain.com`
- `GOOGLE_CALLBACK_URL=https://your-api-domain.com/auth/google/callback`
- `SLACK_REDIRECT_URI=https://your-api-domain.com/auth/slack/callback`

Add the frontend domain as an authorized JavaScript origin in Google Cloud Console. In Slack, enable the `chat:write` scope and install the app in the workspace used for the demo. Google and Slack client ID/secret pairs must be configured together. Production sessions use secure, cross-site-compatible cookies behind a trusted TLS reverse proxy; the development HTTP defaults remain available locally.

## Architecture

- Each recipient is persisted in PostgreSQL before a BullMQ delayed job is created.
- BullMQ/Redis owns delayed execution; there are no cron jobs.
- A worker claims a row with an atomic status update, applies a Redis-backed per-sender hourly limit (`MAX_EMAILS_PER_HOUR_PER_SENDER`, default `200`) and a minimum inter-send delay, then sends through Ethereal SMTP. The counter key includes the sender and UTC hour window, so two senders do not consume each other's quota; the limit is shared safely by all workers and instances.
- Jobs support BullMQ priority (`1` high, `2` normal, `3` low); priority is persisted with the email and retained when a rate-limited job is rescheduled.
- Completed and inconclusive messages are indexed in Elasticsearch when configured. Startup creates the `emails` index with explicit mappings, and indexing/search use bounded exponential retries. Elasticsearch failures are isolated: email delivery status is not changed by an indexing failure, and search returns an empty result while logging the infrastructure error.
- The database status and BullMQ job id provide restart-safe recovery. On startup and every `RECOVERY_INTERVAL_MS`, the service rebuilds missing jobs. A `sending` row older than `STUCK_JOB_TIMEOUT_MS` is marked `delivery_unknown` rather than retried, because an SMTP timeout can occur after the provider accepted the message. Every email also uses a deterministic `Message-ID` derived from its database ID. This prevents automatic duplicate attempts, while acknowledging that SMTP itself does not provide a universal exactly-once delivery guarantee.
- Rate-limit hits are rescheduled into the next hour window and notify Slack through the stored OAuth token when connected.
- Every HTTP request receives an `x-request-id` response header and emits a structured JSON completion log with method, path, status, and duration. Authenticated operators can inspect queue, email-status, worker, uptime, and memory metrics at `GET /api/metrics`; the Bull Board remains available for detailed queue inspection.
- Automated backend tests cover scheduling validation, update validation, validation messages, request correlation IDs, and observability counters. Run them with `npm test`.
- PostgreSQL schema changes are versioned in `backend/migrations`. The API applies pending migrations at startup, while deployments can run `npm run migrate -w backend` as a separate release step. Applied migration versions are stored in `schema_migrations`, so a migration runs once and failed migrations roll back.

## Configuration

See `backend/.env.example`. `WORKER_CONCURRENCY`, `MIN_SEND_DELAY_MS`, `STUCK_JOB_TIMEOUT_MS`, `RECOVERY_INTERVAL_MS`, `ELASTICSEARCH_RETRY_COUNT`, `ELASTICSEARCH_RETRY_DELAY_MS`, and `MAX_EMAILS_PER_HOUR_PER_SENDER` are configurable. Emails whose SMTP outcome cannot be proven are intentionally held in `delivery_unknown` for manual operational review instead of being automatically resent. PostgreSQL, Redis, and Elasticsearch can be started with `docker compose up -d`.
