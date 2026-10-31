import "dotenv/config";

export const config = {
  nodeEnv: process.env.NODE_ENV ?? "development",
  port: Number(process.env.PORT ?? 4000),
  frontendUrl: process.env.FRONTEND_URL ?? "http://localhost:5173",
  googleCallbackUrl: process.env.GOOGLE_CALLBACK_URL ?? "http://localhost:4000/auth/google/callback",
  slackRedirectUri: process.env.SLACK_REDIRECT_URI ?? "http://localhost:4000/auth/slack/callback",
  redisUrl: process.env.REDIS_URL ?? "redis://localhost:6379",
  concurrency: Number(process.env.WORKER_CONCURRENCY ?? 10),
  minDelayMs: Number(process.env.MIN_SEND_DELAY_MS ?? 2000),
  stuckJobTimeoutMs: Number(process.env.STUCK_JOB_TIMEOUT_MS ?? 15 * 60 * 1000),
  recoveryIntervalMs: Number(process.env.RECOVERY_INTERVAL_MS ?? 60 * 1000),
  elasticsearchRetryCount: Number(process.env.ELASTICSEARCH_RETRY_COUNT ?? 3),
  elasticsearchRetryDelayMs: Number(process.env.ELASTICSEARCH_RETRY_DELAY_MS ?? 500),
  maxEmailsPerHourPerSender: Number(
    process.env.MAX_EMAILS_PER_HOUR_PER_SENDER ?? process.env.MAX_EMAILS_PER_HOUR ?? 200
  ),
};

export function validateProductionConfig() {
  if (config.nodeEnv !== "production") return;
  const required = ["DATABASE_URL", "SESSION_SECRET", "FRONTEND_URL"];
  const missing = required.filter((name) => !process.env[name]);
  if (missing.length) throw new Error(`Missing production configuration: ${missing.join(", ")}`);
  if (process.env.SESSION_SECRET === "dev-secret" || process.env.SESSION_SECRET === "replace-me") {
    throw new Error("SESSION_SECRET must be replaced with a long random value in production");
  }
  for (const [name, value] of [["FRONTEND_URL", config.frontendUrl], ["GOOGLE_CALLBACK_URL", config.googleCallbackUrl], ["SLACK_REDIRECT_URI", config.slackRedirectUri]]) {
    if (!value.startsWith("https://")) throw new Error(`${name} must use https:// in production`);
  }
  const googleConfigured = Boolean(process.env.GOOGLE_CLIENT_ID || process.env.GOOGLE_CLIENT_SECRET);
  if (googleConfigured && (!process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_CLIENT_SECRET)) {
    throw new Error("GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must be configured together");
  }
  const slackConfigured = Boolean(process.env.SLACK_CLIENT_ID || process.env.SLACK_CLIENT_SECRET);
  if (slackConfigured && (!process.env.SLACK_CLIENT_ID || !process.env.SLACK_CLIENT_SECRET)) {
    throw new Error("SLACK_CLIENT_ID and SLACK_CLIENT_SECRET must be configured together");
  }
}
