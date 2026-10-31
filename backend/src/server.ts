import express from "express";
import cors from "cors";
import session from "express-session";
import passport from "passport";
import { Strategy as GoogleStrategy } from "passport-google-oauth20";
import { createBullBoard } from "@bull-board/api";
import { BullMQAdapter } from "@bull-board/api/bullMQAdapter";
import { ExpressAdapter } from "@bull-board/express";
import { config, validateProductionConfig } from "./config";
import { emailQueue, recoverJobs, startWorker } from "./queue";
import { initDb, pool } from "./db";
import { searchEmails } from "./search";
import { scheduleEmailSchema, updateEmailSchema, validationMessage } from "./validation";
import { ensureSearchIndex } from "./search";
import { logError, metrics, requestLogging } from "./observability";

const app = express();
if (config.nodeEnv === "production") app.set("trust proxy", 1);
app.use(requestLogging);
app.use(cors({ origin: config.frontendUrl, credentials: true }));
app.use(express.json({ limit: "2mb" }));
app.use(session({
  secret: process.env.SESSION_SECRET ?? "dev-secret",
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: config.nodeEnv === "production" ? "none" : "lax",
    secure: config.nodeEnv === "production",
  },
}));
app.use(passport.initialize());
app.use(passport.session());

const bullBoardAdapter = new ExpressAdapter();
bullBoardAdapter.setBasePath("/admin/queues");
createBullBoard({
  queues: [new BullMQAdapter(emailQueue)],
  serverAdapter: bullBoardAdapter,
});

passport.serializeUser((user, done) => done(null, user));
passport.deserializeUser((user, done) => done(null, user as Express.User));
if (process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET) {
  passport.use(new GoogleStrategy({
    clientID: process.env.GOOGLE_CLIENT_ID, clientSecret: process.env.GOOGLE_CLIENT_SECRET,
    callbackURL: config.googleCallbackUrl,
  }, async (_access, _refresh, profile, done) => {
    const email = profile.emails?.[0]?.value;
    if (!email) return done(new Error("Google account has no email"));
    const result = await pool.query(
      `INSERT INTO users (email,name,avatar,google_id) VALUES ($1,$2,$3,$4)
       ON CONFLICT (email) DO UPDATE SET name=EXCLUDED.name, avatar=EXCLUDED.avatar, google_id=EXCLUDED.google_id
       RETURNING *`, [email, profile.displayName, profile.photos?.[0]?.value, profile.id]
    );
    await pool.query("INSERT INTO senders (user_id,email,display_name) VALUES ($1,$2,$3) ON CONFLICT (user_id,email) DO NOTHING", [result.rows[0].id, email, profile.displayName]);
    done(null, result.rows[0]);
  }));
}

function auth(req: express.Request, res: express.Response, next: express.NextFunction) {
  if (req.user) return next();
  res.status(401).json({ error: "Authentication required" });
}

app.get("/health", (_req, res) => res.json({ ok: true }));
app.get("/api/metrics", auth, async (_req, res, next) => {
  try {
    const [queueCounts, statusCounts] = await Promise.all([
      emailQueue.getJobCounts("waiting", "active", "completed", "failed", "delayed", "paused"),
      pool.query("SELECT status, COUNT(*)::int AS count FROM emails GROUP BY status"),
    ]);
    res.json({
      process: { uptimeSeconds: Math.round(process.uptime()), memoryRssBytes: process.memoryUsage().rss },
      queue: queueCounts,
      emails: Object.fromEntries(statusCounts.rows.map((row) => [row.status, row.count])),
      worker: metrics,
    });
  } catch (error) { next(error); }
});
app.use("/admin/queues", auth, bullBoardAdapter.getRouter());
app.get("/auth/google", (req, res, next) => {
  if (!process.env.GOOGLE_CLIENT_ID) return res.status(503).json({ error: "Google OAuth is not configured" });
  passport.authenticate("google", {
    scope: ["profile", "email"],
    prompt: "select_account",
    accessType: "offline",
  })(req, res, next);
});
app.get("/auth/google/callback", passport.authenticate("google", { failureRedirect: `${config.frontendUrl}/login` }), (_req, res) => res.redirect(config.frontendUrl));
app.get("/auth/dev-login", async (req, res, next) => {
  try {
    const result = await pool.query(`INSERT INTO users (email,name,avatar) VALUES ('oliver.brown@domain.io','Oliver Brown',NULL) ON CONFLICT (email) DO UPDATE SET name='Oliver Brown' RETURNING *`);
    await pool.query("INSERT INTO senders (user_id,email,display_name) VALUES ($1,$2,$3) ON CONFLICT (user_id,email) DO NOTHING", [result.rows[0].id, "oliver.brown@domain.io", "Oliver Brown"]);
    req.login(result.rows[0], (error) => error ? next(error) : res.redirect(config.frontendUrl));
  } catch (error) { next(error); }
});
app.post("/auth/logout", (req, res, next) => req.logout((error) => error ? next(error) : res.json({ ok: true })));
app.get("/api/me", auth, (req, res) => res.json(req.user));
app.get("/api/senders", auth, async (req, res, next) => {
  try {
    const result = await pool.query("SELECT id, email, display_name, active FROM senders WHERE user_id=$1 ORDER BY created_at ASC", [(req.user as { id: string }).id]);
    res.json(result.rows);
  } catch (error) { next(error); }
});
app.post("/api/senders", auth, async (req, res, next) => {
  try {
    const email = String(req.body?.email ?? "").trim().toLowerCase();
    const displayName = req.body?.displayName ? String(req.body.displayName).trim().slice(0, 120) : null;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: "A valid sender email is required" });
    const result = await pool.query(
      "INSERT INTO senders (user_id,email,display_name) VALUES ($1,$2,$3) ON CONFLICT (user_id,email) DO UPDATE SET active=true, display_name=EXCLUDED.display_name RETURNING id,email,display_name,active",
      [(req.user as { id: string }).id, email, displayName]
    );
    res.status(201).json(result.rows[0]);
  } catch (error) { next(error); }
});
app.delete("/api/senders/:id", auth, async (req, res, next) => {
  try {
    const result = await pool.query("UPDATE senders SET active=false WHERE id=$1 AND user_id=$2 RETURNING id", [req.params.id, (req.user as { id: string }).id]);
    if (!result.rowCount) return res.status(404).json({ error: "Sender not found" });
    res.json({ ok: true });
  } catch (error) { next(error); }
});

app.post("/api/emails/schedule", auth, async (req, res, next) => {
  try {
    const parsed = scheduleEmailSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: validationMessage(parsed.error) });
    const { recipients, subject, body, startAt, delayMs, priority, sender } = parsed.data;
    const user = req.user as { id: string };
    const senderResult = await pool.query("SELECT id,email FROM senders WHERE user_id=$1 AND email=$2 AND active=true", [user.id, sender]);
    if (!senderResult.rowCount) return res.status(400).json({ error: "Sender is not connected to this account" });
    const senderRecord = senderResult.rows[0];
    const created = [];
    for (let index = 0; index < recipients.length; index += 1) {
      const scheduledAt = new Date(new Date(startAt).getTime() + index * delayMs);
      const row = await pool.query(
        `INSERT INTO emails (user_id,sender_id,recipient,sender,subject,body,scheduled_at,priority) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
        [user.id, senderRecord.id, recipients[index], senderRecord.email, subject, body, scheduledAt, priority]
      );
      const email = row.rows[0];
      const job = await emailQueue.add("send-email", { emailId: email.id, sender, userId: user.id, priority: email.priority }, { delay: Math.max(0, scheduledAt.getTime() - Date.now()), priority: email.priority, jobId: email.id, removeOnComplete: true, removeOnFail: 1000 });
      await pool.query("UPDATE emails SET job_id=$2 WHERE id=$1", [email.id, job.id]);
      created.push(email);
    }
    res.status(201).json({ count: created.length, emails: created });
  } catch (error) { next(error); }
});

app.get("/api/emails", auth, async (req, res, next) => {
  try {
    const user = req.user as { id: string };
    const status = req.query.status === "sent" ? "sent" : "scheduled";
    const result = await pool.query("SELECT * FROM emails WHERE user_id=$1 AND status=$2 ORDER BY scheduled_at ASC", [user.id, status]);
    res.json(result.rows);
  } catch (error) { next(error); }
});
app.get("/api/emails/:id", auth, async (req, res, next) => {
  try {
    const result = await pool.query("SELECT * FROM emails WHERE id=$1 AND user_id=$2", [req.params.id, (req.user as { id: string }).id]);
    if (!result.rowCount) return res.status(404).json({ error: "Email not found" });
    res.json(result.rows[0]);
  } catch (error) { next(error); }
});
app.patch("/api/emails/:id", auth, async (req, res, next) => {
  try {
    const parsed = updateEmailSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: validationMessage(parsed.error) });
    const { subject, body, scheduledAt } = parsed.data;
    const result = await pool.query(
      `UPDATE emails SET subject=COALESCE($3, subject), body=COALESCE($4, body),
       scheduled_at=COALESCE($5::timestamptz, scheduled_at)
       WHERE id=$1 AND user_id=$2 AND status='scheduled' RETURNING *`,
      [req.params.id, (req.user as { id: string }).id, subject ?? null, body ?? null, scheduledAt ?? null]
    );
    if (!result.rowCount) return res.status(404).json({ error: "Scheduled email not found or is no longer editable" });
    const email = result.rows[0];
    if (email.job_id) {
      const job = await emailQueue.getJob(email.job_id);
      if (job) {
        await job.remove();
        await emailQueue.add("send-email", { emailId: email.id, sender: email.sender, userId: email.user_id, priority: email.priority }, { jobId: email.id, delay: Math.max(0, new Date(email.scheduled_at).getTime() - Date.now()), priority: email.priority, removeOnComplete: true, removeOnFail: 1000 });
      }
    }
    res.json(email);
  } catch (error) { next(error); }
});
app.get("/api/emails/search", auth, async (req, res, next) => {
  try { res.json(await searchEmails((req.user as { id: string }).id, String(req.query.q ?? ""))); } catch (error) { next(error); }
});

app.get("/auth/slack", auth, (_req, res) => {
  const params = new URLSearchParams({ client_id: process.env.SLACK_CLIENT_ID ?? "", scope: "chat:write", redirect_uri: config.slackRedirectUri });
  if (!process.env.SLACK_CLIENT_ID) return res.status(503).json({ error: "Slack OAuth is not configured" });
  res.redirect(`https://slack.com/oauth/v2/authorize?${params}`);
});
app.get("/api/slack/status", auth, async (req, res, next) => {
  try {
    const result = await pool.query("SELECT slack_token IS NOT NULL AS connected FROM users WHERE id=$1", [(req.user as { id: string }).id]);
    res.json({ connected: Boolean(result.rows[0]?.connected) });
  } catch (error) { next(error); }
});
app.delete("/api/slack", auth, async (req, res, next) => {
  try {
    await pool.query("UPDATE users SET slack_token=NULL WHERE id=$1", [(req.user as { id: string }).id]);
    res.json({ connected: false });
  } catch (error) { next(error); }
});
app.get("/auth/slack/callback", auth, async (req, res, next) => {
  try {
    const code = String(req.query.code ?? "");
    const response = await fetch("https://slack.com/api/oauth.v2.access", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ client_id: process.env.SLACK_CLIENT_ID ?? "", client_secret: process.env.SLACK_CLIENT_SECRET ?? "", code, redirect_uri: config.slackRedirectUri }) });
    const data = await response.json() as { access_token?: string };
    if (!data.access_token) return res.status(400).send("Slack authorization failed");
    await pool.query("UPDATE users SET slack_token=$2 WHERE id=$1", [(req.user as { id: string }).id, data.access_token]);
    res.redirect(config.frontendUrl);
  } catch (error) { next(error); }
});

app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  logError("http_error", error);
  res.status(500).json({ error: error instanceof Error ? error.message : "Internal server error" });
});

try {
  validateProductionConfig();
} catch (error) {
  console.error("Configuration validation failed", error);
  process.exit(1);
}

initDb().then(async () => {
  await ensureSearchIndex();
  await recoverJobs();
  startWorker();
  setInterval(() => {
    recoverJobs().catch((error) => console.error("Queue recovery failed", error));
  }, config.recoveryIntervalMs).unref();
  app.listen(config.port, () => console.log(`API listening on ${config.port}`));
}).catch((error) => { console.error("Database initialization failed", error); process.exit(1); });
