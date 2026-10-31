# ReachInbox Email Scheduler

ReachInbox is a small email-scheduling dashboard. You can upload a recipient list, write an email, choose when it should be sent, and track what happened. The browser runs the dashboard; the Node.js backend stores the data and runs the delivery worker.

This README describes the current implementation and a small personal deployment. The easiest hosted setup is:

- **Frontend:** Cloudflare Pages
- **API/worker:** Render Web Service (Docker)
- **Database:** Neon PostgreSQL
- **Queue and rate limiting:** Upstash Redis over TLS
- **Notifications:** Slack OAuth (optional)
- **Email testing:** Ethereal SMTP (built in)

The project is intentionally not an enterprise bulk-mailing system. It is designed to be understandable, easy to run locally, and inexpensive to host.

## Features

- Google OAuth login when configured, plus a development-only login route for local testing.
- Sender management with one default sender created for each user.
- CSV/TXT recipient-list upload in the browser.
- Delayed email scheduling with start time, priority, inter-send delay, and per-sender hourly limits.
- BullMQ queue dashboard at `/admin/queues`.
- Scheduled and sent email views with detail/edit flows.
- Optional Elasticsearch full-text search.
- Slack OAuth connection and rate-limit notifications.
- Request IDs, structured request logs, worker metrics, queue metrics, and health checks.
- Restart-safe queue recovery and explicit `delivery_unknown` handling for inconclusive SMTP outcomes.

## Repository layout

```text
backend/
  migrations/       PostgreSQL migrations
  src/
    config.ts       Environment loading and production validation
    db.ts           PostgreSQL pool and migration runner
    mailer.ts       SMTP/Ethereal transport
    queue.ts        BullMQ queue, worker, rate limiting, recovery
    search.ts       Optional Elasticsearch indexing/search
    server.ts       Express routes, sessions, OAuth, API startup
    slack.ts        Slack notifications
    validation.ts   Request schemas
frontend/
  src/main.tsx      React dashboard and API client
  src/styles.css    Dashboard styles
scripts/
  e2e-smoke.ts      Deployment smoke test
docker-compose.yml  Local PostgreSQL, Redis, and Elasticsearch
```

## Requirements

- Node.js 22 or newer
- npm
- Docker Desktop for the local dependency stack
- A GitHub repository for hosted deployment

## Local setup

The shortest path to a working local copy is: install packages, start the supporting containers, create the backend environment file, run migrations, and start the apps.

Install dependencies from the repository root:

```powershell
npm install
```

Start local PostgreSQL, Redis, and Elasticsearch:

```powershell
docker compose up -d
```

Create the backend environment file:

```powershell
Copy-Item backend\.env.example backend\.env
```

### Backend environment variables

For local Docker services, set these values in `backend/.env`:

```env
NODE_ENV=development
DATABASE_URL=postgresql://reachinbox:reachinbox@localhost:5432/reachinbox
REDIS_URL=redis://localhost:6379
ELASTICSEARCH_URL=http://localhost:9200
FRONTEND_URL=http://localhost:5173
SESSION_SECRET=dev-secret
ETHEREAL_AUTO_CREATE=true
```

### Run the backend

The backend includes the Express API, PostgreSQL persistence, Redis/BullMQ queue, and BullMQ worker. Apply migrations first:

```powershell
npm run migrate -w backend
```

Start only the backend API and worker:

```powershell
npm run dev -w backend
```

Or start backend and frontend together:

```powershell
npm run dev
```

### Run the frontend

If the backend is already running, start Vite separately:

```powershell
npm run dev -w frontend
```

The local URLs are:

- Frontend: `http://localhost:5173`
- API: `http://localhost:4000`
- API health: `http://localhost:4000/health`
- Bull Board: `http://localhost:4000/admin/queues`

When Google OAuth is not configured, local development can use:

```text
http://localhost:4000/auth/dev-login
```

Do not expose that route in a public deployment.

## Ethereal Email setup

Ethereal is the development SMTP provider used by the current mailer. It captures messages for preview and does not deliver them to real recipient inboxes.

### Automatic test account

The easiest local setup is:

```env
ETHEREAL_AUTO_CREATE=true
ETHEREAL_USER=
ETHEREAL_PASS=
```

On the first send, Nodemailer creates a temporary Ethereal account. The backend logs include a preview URL for the message.

### Existing Ethereal account

Create an account at `https://ethereal.email/create`, then set:

```env
ETHEREAL_AUTO_CREATE=false
ETHEREAL_USER=your-ethereal-username
ETHEREAL_PASS=your-ethereal-password
```

The current transport uses `smtp.ethereal.email` on port `587` with STARTTLS. Do not use a normal Gmail password. Gmail requires an App Password, and some managed accounts do not provide that feature.

## Checks and tests

Run the type check, production build, and backend tests from the root:

```powershell
npm run typecheck
npm run build
npm test
```

Run the smoke test against a deployed environment:

```powershell
$env:E2E_API_URL="https://your-api-domain"
$env:E2E_FRONTEND_URL="https://your-frontend-domain"
npm run e2e:smoke
```

The smoke test checks API/frontend availability, authentication, sender loading, scheduling, persistence, queue metrics, and logout. It does not wait for or send the test email.

## Neon PostgreSQL setup

The repository is linked to a Neon project through `neon.ts`. The Neon CLI can create or verify the project and pull environment variables:

```powershell
npm i -g neon@latest
neon login
neon deploy
neon env pull
```

The CLI writes `DATABASE_URL`, `DATABASE_URL_UNPOOLED`, and `NEON_BRANCH` to the root `.env.local`. That file is ignored and must never be committed.

Connection usage:

- `DATABASE_URL`: application traffic.
- `DATABASE_URL_UNPOOLED`: direct connection for migrations and administrative operations.

This application uses the existing `pg` driver. The backend loads the root `.env.local` first and retains `backend/.env` as a fallback. Migrations are managed as SQL files in `backend/migrations/` and are applied once through the `schema_migrations` table.

For a hosted Render service, copy the complete Neon `DATABASE_URL` value into the Render environment variable named `DATABASE_URL`. Do not put the connection string in source control or chat.

## Upstash Redis setup

Create an Upstash Redis database and use its TLS TCP connection:

```env
REDIS_URL=rediss://default:YOUR_TOKEN@YOUR_ENDPOINT:6379
```

Use the normal token, not the read-only token. The `rediss://` scheme is required when TLS is enabled.

Redis is used by BullMQ for delayed jobs and by the worker for:

- Per-sender hourly quotas.
- Minimum spacing between messages.
- Queue recovery and rescheduling.

If a Redis token is exposed, rotate it in Upstash immediately and update every deployment that uses it.

## Email configuration

The current mailer uses Ethereal SMTP:

```env
ETHEREAL_AUTO_CREATE=true
```

This creates a test account automatically. Messages are previewable through an Ethereal URL but are not delivered to real recipient inboxes.

For a real SMTP provider, the mailer must be updated to support that provider's host, port, TLS mode, username, and password. Do not use a normal Gmail password. Gmail requires an App Password, and managed accounts may not offer that feature.

## Slack OAuth setup

Slack is optional. Create an app at `https://api.slack.com/apps`, then configure:

```text
Redirect URL:
https://your-api-domain/auth/slack/callback
```

Add the user token scope:

```text
chat:write
```

Set these API environment variables:

```env
SLACK_CLIENT_ID=...
SLACK_CLIENT_SECRET=...
SLACK_REDIRECT_URI=https://your-api-domain/auth/slack/callback
```

The user must already be logged in before selecting **Connect Slack**. The app stores the resulting token for that user and uses it for rate-limit notifications.

## Hosted deployment

### 1. Push to GitHub

Keep secrets out of Git:

```gitignore
node_modules/
backend/.env
.env
.env.*
!.env.example
dist/
coverage/
```

Push the repository to a private GitHub repository.

### 2. Deploy the backend to Render

Create a Render Web Service with:

```text
Language: Docker
Branch: main
Region: Singapore (or the closest available region)
Root directory: empty
Docker build context: .
Dockerfile path: backend/Dockerfile
Compute: Free
Health check path: /health
Pre-deploy command: empty
```

The Dockerfile builds the backend workspace and starts `node backend/dist/server.js`. Render should not run a separate build or start command.

Add these Render variables:

```env
NODE_ENV=production
PORT=4000
DATABASE_URL=your-Neon-DATABASE_URL
REDIS_URL=your-Upstash-rediss-URL
SESSION_SECRET=long-random-secret
FRONTEND_URL=https://temporary.pages.dev
GOOGLE_CALLBACK_URL=https://your-render-service.onrender.com/auth/google/callback
SLACK_REDIRECT_URI=https://your-render-service.onrender.com/auth/slack/callback
ETHEREAL_AUTO_CREATE=true
WORKER_CONCURRENCY=1
MIN_SEND_DELAY_MS=2000
MAX_EMAILS_PER_HOUR_PER_SENDER=50
STUCK_JOB_TIMEOUT_MS=900000
RECOVERY_INTERVAL_MS=60000
```

Do not set `ELASTICSEARCH_URL` unless Elasticsearch is separately available. Search is optional.

The production validator requires `FRONTEND_URL`, `GOOGLE_CALLBACK_URL`, and `SLACK_REDIRECT_URI` to use HTTPS, even if Google or Slack OAuth is not enabled yet.

### 3. Deploy the frontend to Cloudflare Pages

For a Git-connected Cloudflare Pages project, use:

```text
Production branch: main
Root directory: /
Build command: npm run build -w frontend
Build output directory: frontend/dist
Deploy command: empty
```

Cloudflare Pages automatically publishes the output directory after the build. Do not add `npx wrangler deploy` to a Git-connected Pages build unless you intentionally configure a valid Cloudflare API token.

Add the production variable:

```env
VITE_API_URL=https://your-render-service.onrender.com
```

If using manual Wrangler deployment instead, authenticate locally with `npx wrangler login` and run:

```powershell
npx wrangler pages deploy frontend\dist --project-name your-pages-project
```

### 4. Finish CORS and OAuth configuration

After Cloudflare provides the frontend URL, replace the Render value:

```env
FRONTEND_URL=https://your-project.pages.dev
```

For Google OAuth, use:

```text
Authorized JavaScript origin:
https://your-project.pages.dev

Authorized redirect URI:
https://your-render-service.onrender.com/auth/google/callback
```

For Slack OAuth, use the redirect URL shown above and add `chat:write`.

Redeploy Render after changing environment variables.

## Architecture and implementation

The basic idea is simple: PostgreSQL remembers what should happen, Redis/BullMQ remembers when a job should run, and the worker performs the send. Keeping those responsibilities separate means the API can restart without losing scheduled email rows.

### System flowchart

```mermaid
flowchart LR
    User[User in browser]
    Frontend[React/Vite frontend<br/>Cloudflare Pages]
    API[Express API<br/>Render Web Service]
    Session[Express session]
    DB[(PostgreSQL<br/>Neon)]
    Redis[(Redis<br/>Upstash)]
    Queue[BullMQ delayed queue]
    Worker[Email worker]
    SMTP[Ethereal SMTP<br/>preview inbox]
    Search[(Optional Elasticsearch)]
    Slack[Slack OAuth/API]

    User -->|Open dashboard and login| Frontend
    Frontend -->|HTTPS API requests<br/>credentials included| API
    API <--> Session
    API -->|Read/write users,<br/>senders, and emails| DB
    API -->|Create delayed jobs| Queue
    Queue <--> Redis
    Worker -->|Claim scheduled email| DB
    Worker -->|Read job state,<br/>rate limits, send spacing| Redis
    Worker -->|Send message| SMTP
    Worker -->|Update sent or<br/>delivery_unknown status| DB
    Worker -.->|Index sent messages| Search
    Frontend -.->|Search requests| API
    API -.->|Slack OAuth and<br/>rate-limit notifications| Slack

    DB -.->|Startup recovery scans<br/>scheduled rows| Worker
    Worker -.->|Recreates missing jobs| Queue
```

### Scheduling and recovery flowchart

```mermaid
flowchart TD
    Compose[User composes email<br/>and uploads recipient list]
    Validate[Validate recipients,<br/>content, sender, and future time]
    Persist[Insert email row<br/>with status scheduled]
    Enqueue[Create BullMQ delayed job]
    Wait[Wait until scheduled time]
    Claim[Atomically change<br/>scheduled to sending]
    Limits{Redis limits available?}
    Reschedule[Reschedule job for<br/>next eligible time]
    Send[Send through SMTP]
    Success[Update PostgreSQL:<br/>status sent]
    Unknown[Update PostgreSQL:<br/>status delivery_unknown]
    Restart[API/worker restarts]
    Recover[Scan PostgreSQL for<br/>scheduled rows]
    Rebuild[Recreate missing BullMQ jobs]

    Compose --> Validate --> Persist --> Enqueue --> Wait --> Claim --> Limits
    Limits -->|No| Reschedule --> Wait
    Limits -->|Yes| Send
    Send -->|Success| Success
    Send -->|Timeout or uncertain result| Unknown
    Restart --> Recover --> Rebuild --> Wait
```

### Request and session flow

Express enables CORS for `FRONTEND_URL`, parses JSON, and creates a secure session in production. Passport serializes the authenticated user into the session. Protected routes use the shared `auth` middleware.

### Scheduling flow

1. The frontend uploads a CSV/TXT file and extracts recipient addresses locally.
2. `POST /api/emails/schedule` validates recipients, subject, body, sender, and future start time.
3. Each email is inserted into PostgreSQL before a BullMQ delayed job is created.
4. The worker claims each row atomically by changing `scheduled` to `sending`.
5. Redis enforces spacing and the per-sender hourly limit.
6. SMTP delivery changes the row to `sent`, or to `delivery_unknown` when the outcome cannot be proven.

### Persistence and restart recovery

PostgreSQL is the source of truth for users, senders, email rows, statuses, scheduling timestamps, priorities, job IDs, delivery attempts, message IDs, and errors. Each migration is recorded in `schema_migrations`, so migrations run once and failed migrations roll back.

BullMQ stores delayed and active job state in Redis. On startup and every `RECOVERY_INTERVAL_MS`, the worker scans PostgreSQL for `scheduled` rows and recreates missing BullMQ jobs. A `sending` row older than `STUCK_JOB_TIMEOUT_MS` becomes `delivery_unknown` instead of being blindly retried after a possible SMTP acceptance.

Each message receives a deterministic `Message-ID` based on its database ID. This prevents automatic duplicate attempts from generating different message identifiers, while SMTP itself cannot guarantee universal exactly-once delivery.

### Rate limiting and concurrency

BullMQ runs the worker with `WORKER_CONCURRENCY` concurrent jobs. Each job is claimed with an atomic PostgreSQL update from `scheduled` to `sending`, preventing multiple workers from sending the same row.

Redis provides two shared controls:

- A per-sender UTC-hour counter limits sends to `MAX_EMAILS_PER_HOUR_PER_SENDER`.
- A per-sender timestamp enforces `MIN_SEND_DELAY_MS` between messages.

When a limit is reached, the job is rescheduled for the next eligible time with its original priority. Because counters live in Redis, limits are shared across workers and instances. Slack can be notified when a rate limit is reached and Slack OAuth is connected.

### Search

When `ELASTICSEARCH_URL` is configured, startup creates the `emails` index with explicit mappings. Indexing and querying use bounded exponential retries. Search failures are isolated from delivery: an indexing failure does not change email delivery status.

### Observability

Every response receives an `x-request-id`. Completion logs include method, path, status, and duration. Authenticated operators can inspect `/api/metrics`, while Bull Board exposes detailed queue state.

## Assumptions, shortcuts, and trade-offs

The following choices are deliberate:

- **Small personal workload:** The default deployment targets one operator and a small recipient list, not a large multi-tenant sending platform.
- **Ethereal instead of real SMTP:** Ethereal keeps setup safe and free, but messages are previews only. Real delivery requires adding a provider-specific SMTP configuration.
- **Development login remains available:** `/auth/dev-login` is convenient locally, but it must be disabled or removed before sharing a public deployment.
- **Memory-backed sessions:** Express's default session store is acceptable for a single hobby instance, but sessions are lost when the service restarts or scales. A shared PostgreSQL or Redis session store would be needed for production-scale use.
- **Elasticsearch is optional:** Leaving `ELASTICSEARCH_URL` unset keeps hosting simple and reduces memory use. Scheduling and delivery still work, but search is unavailable.
- **At-least-once operational model:** PostgreSQL status updates, deterministic message IDs, and `delivery_unknown` reduce duplicate risk. SMTP cannot provide a universal exactly-once guarantee, so an interrupted send may require manual review.
- **Render free-tier sleeping:** A free web service can sleep while idle. The first request may be slow, and a scheduled job should not be treated as a guaranteed real-time delivery service on that tier.
- **Browser-side recipient parsing:** CSV/TXT email extraction happens in the browser for simplicity. The backend still validates recipients before persistence, but the UI is not a full CSV-import system.
- **No file storage:** Uploaded lists are parsed in memory and are not stored. This keeps the system simple but means the original upload cannot be recovered later.
- **Single-region deployment:** The suggested free providers are configured for convenience and low cost, not multi-region availability or disaster recovery.

## API surface

```text
GET    /health
GET    /api/me
GET    /api/metrics
GET    /api/senders
POST   /api/senders
DELETE /api/senders/:id
POST   /api/emails/schedule
GET    /api/emails
GET    /api/emails/:id
PATCH  /api/emails/:id
GET    /api/emails/search
GET    /api/slack/status
DELETE /api/slack
POST   /auth/logout
```

OAuth routes:

```text
GET /auth/google
GET /auth/google/callback
GET /auth/slack
GET /auth/slack/callback
```

## Configuration reference

See [`backend/.env.example`](./backend/.env.example). Common operational settings include:

- `WORKER_CONCURRENCY`
- `MIN_SEND_DELAY_MS`
- `MAX_EMAILS_PER_HOUR_PER_SENDER`
- `STUCK_JOB_TIMEOUT_MS`
- `RECOVERY_INTERVAL_MS`
- `ELASTICSEARCH_RETRY_COUNT`
- `ELASTICSEARCH_RETRY_DELAY_MS`

Never commit `backend/.env`, root `.env.local`, provider tokens, OAuth client secrets, SMTP passwords, or session secrets.

## Implemented feature map

### Backend

- **Scheduler:** Validates future send times, persists one row per recipient, creates delayed BullMQ jobs, supports priority, and reschedules rate-limited jobs.
- **Persistence:** PostgreSQL stores users, senders, email content, status, timestamps, job IDs, delivery attempts, deterministic message IDs, and operational errors.
- **Queue and worker:** Redis-backed BullMQ processes delayed jobs with configurable `WORKER_CONCURRENCY`.
- **Rate limiting:** Redis-backed per-sender hourly quotas and minimum inter-send delays configured through environment variables.
- **Restart safety:** Migration tracking, missing-job recovery, stale-send protection, and explicit `delivery_unknown` state.
- **Authentication:** Express sessions, Passport Google OAuth, development login for local-only testing, and protected API routes.
- **Sender management:** Authenticated create/list/delete sender endpoints and automatic default sender creation.
- **Email APIs:** Schedule, list by status, fetch details, edit scheduled messages, and search when Elasticsearch is configured.
- **Slack integration:** Slack OAuth connection, connection status, disconnect endpoint, and rate-limit notifications.
- **Operations:** `/health`, `/api/metrics`, request correlation IDs, structured logs, and Bull Board queue inspection.

### Frontend

- **Login:** Google login link and local development-login fallback.
- **Dashboard:** Scheduled and sent message counts, refresh controls, search, and date filtering.
- **Compose:** Sender selection, CSV/TXT lead-list upload, recipient extraction, subject/body editor, start time, delay, hourly limit, and priority controls.
- **Tables/lists:** Scheduled and sent email lists with recipient, time, status, subject, and preview content.
- **Email details:** View message details and edit scheduled emails.
- **Sender and Slack controls:** Profile menu, Slack connect/disconnect action, and logout.
- **API integration:** Shared credentialed fetch client with session cookies and user-facing error states.
- **Responsive UI:** React/Vite dashboard styling with reusable status, action, and compose controls.
