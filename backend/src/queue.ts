import { Queue, Worker, Job } from "bullmq";
import IORedis from "ioredis";
import { config } from "./config";
import { pool } from "./db";
import { sendEmail } from "./mailer";
import { indexEmail } from "./search";
import { notifyRateLimit } from "./slack";
import { logError, metrics } from "./observability";

export const redis = new IORedis(config.redisUrl, { maxRetriesPerRequest: null });
export const emailQueue = new Queue("emails", { connection: redis });

type EmailJob = { emailId: string; sender: string; userId: string; priority?: number };

async function enqueueEmail(email: {
  id: string;
  sender: string;
  user_id: string;
  scheduled_at: Date | string;
  priority?: number;
  job_id?: string | null;
}) {
  const jobId = email.job_id ?? email.id;
  const priority = email.priority ?? 2;
  const job = await emailQueue.add(
    "send-email",
    { emailId: email.id, sender: email.sender, userId: email.user_id, priority },
    {
      jobId,
      delay: Math.max(0, new Date(email.scheduled_at).getTime() - Date.now()),
      priority,
      removeOnComplete: true,
      removeOnFail: 1000,
    }
  );
  await pool.query("UPDATE emails SET job_id=$2 WHERE id=$1", [email.id, job.id]);
}

async function rescheduleEmail(email: EmailJob, delay: number, reason: string, priority: number) {
  const jobId = `${email.emailId}:${reason}:${Date.now()}`;
  await emailQueue.add("send-email", email, {
    jobId,
    delay,
    priority,
    removeOnComplete: true,
    removeOnFail: 1000,
  });
  await pool.query("UPDATE emails SET job_id=$2 WHERE id=$1 AND status='scheduled'", [email.emailId, jobId]);
}

export async function recoverJobs() {
  metrics.recoveryRuns += 1;
  const stale = await pool.query(
    `UPDATE emails
     SET status='delivery_unknown', sending_started_at=NULL,
         delivery_unknown_at=now(),
         error=COALESCE(error, 'Delivery outcome is unknown after worker interruption')
     WHERE status='sending'
       AND COALESCE(sending_started_at, created_at) < now() - ($1::bigint * interval '1 millisecond')
     RETURNING id`,
    [config.stuckJobTimeoutMs]
  );

  const scheduled = await pool.query(
    `SELECT id, sender, user_id, scheduled_at, priority, job_id
    FROM emails
    WHERE status='scheduled'`
  );
  for (const email of scheduled.rows) {
    const existing = email.job_id ? await emailQueue.getJob(email.job_id) : null;
    if (!existing) {
      await enqueueEmail(email);
      metrics.recoveredJobs += 1;
    }
  }
  metrics.recoveredStuck += stale.rowCount ?? 0;
  if (stale.rowCount || scheduled.rows.length) {
    console.log(`Queue recovery checked ${scheduled.rows.length} scheduled emails and marked ${stale.rowCount ?? 0} inconclusive sends`);
  }
}

async function reserveRateSlot(sender: string) {
  const now = new Date();
  const hour = new Date(now);
  hour.setMinutes(0, 0, 0);
  const key = `email-rate:${sender}:${hour.toISOString()}`;
  const count = await redis.incr(key);
  if (count === 1) await redis.expire(key, 60 * 60 * 2);
  if (count <= config.maxEmailsPerHourPerSender) return 0;
  await redis.decr(key);
  return hour.getTime() + 60 * 60 * 1000 - now.getTime();
}

async function enforceSendSpacing(sender: string) {
  const key = `email-last-send:${sender}`;
  const now = Date.now();
  const previous = await redis.get(key);
  const wait = previous ? Math.max(0, config.minDelayMs - (now - Number(previous))) : 0;
  await redis.set(key, String(now + wait), "PX", config.minDelayMs + 1000);
  return wait;
}

export function startWorker() {
  return new Worker<EmailJob>("emails", async (job: Job<EmailJob>) => {
    const result = await pool.query("SELECT * FROM emails WHERE id=$1", [job.data.emailId]);
    const email = result.rows[0];
    if (!email || email.status === "sent" || email.status === "delivery_unknown") return;
    const rateWait = await reserveRateSlot(job.data.sender);
    if (rateWait > 0) {
      metrics.rateLimited += 1;
      await notifyRateLimit(job.data.userId, job.data.sender);
      await rescheduleEmail(job.data, rateWait, "rate", job.data.priority ?? 2);
      return;
    }
    const spacingWait = await enforceSendSpacing(job.data.sender);
    if (spacingWait > 0) {
      await rescheduleEmail(job.data, spacingWait, "spacing", job.data.priority ?? 2);
      return;
    }
    const claimed = await pool.query(
      `UPDATE emails
       SET status='sending', sending_started_at=now(), delivery_attempts=delivery_attempts + 1,
           message_id=COALESCE(message_id, '<' || id::text || '@reachinbox.local>')
       WHERE id=$1 AND status='scheduled'
       RETURNING *`,
      [job.data.emailId]
    );
    if (!claimed.rowCount) return;
    try {
      await sendEmail({
        ...claimed.rows[0],
        messageId: claimed.rows[0].message_id,
      });
      const sent = await pool.query("UPDATE emails SET status='sent', sent_at=now(), sending_started_at=NULL WHERE id=$1 RETURNING *", [job.data.emailId]);
      metrics.workerCompleted += 1;
      await indexEmail(sent.rows[0]);
    } catch (error) {
      const message = error instanceof Error ? error.message : "SMTP delivery outcome is unknown";
      const unknown = await pool.query(
        "UPDATE emails SET status='delivery_unknown', error=$2, sending_started_at=NULL, delivery_unknown_at=now() WHERE id=$1 RETURNING *",
        [job.data.emailId, message]
      );
      await indexEmail(unknown.rows[0]);
      metrics.workerFailed += 1;
      logError("email_delivery_unknown", error, { emailId: job.data.emailId });
    }
  }, { connection: redis, concurrency: config.concurrency });
}
