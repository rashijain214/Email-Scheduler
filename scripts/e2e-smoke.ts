import assert from "node:assert/strict";

const apiUrl = (process.env.E2E_API_URL ?? "http://localhost:4000").replace(/\/$/, "");
const frontendUrl = (process.env.E2E_FRONTEND_URL ?? "http://localhost:5173").replace(/\/$/, "");
const loginPath = process.env.E2E_LOGIN_PATH ?? "/auth/dev-login";
let cookie = "";

function rememberCookie(response: Response) {
  const setCookie = response.headers.get("set-cookie");
  if (setCookie) cookie = setCookie.split(";")[0];
}

async function request(path: string, options: RequestInit = {}) {
  const response = await fetch(`${apiUrl}${path}`, {
    redirect: "manual",
    ...options,
    headers: { ...(options.body ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}), ...options.headers },
  });
  rememberCookie(response);
  return response;
}

async function json<T>(path: string, options?: RequestInit) {
  const response = await request(path, options);
  const body = await response.json() as T & { error?: string };
  assert.equal(response.ok, true, `${path} failed (${response.status}): ${body.error ?? "unknown error"}`);
  return body;
}

async function main() {
  const frontendHealth = await fetch(`${frontendUrl}/health`);
  assert.equal(frontendHealth.ok, true, `Frontend health failed: ${frontendHealth.status}`);

  const apiHealth = await json<{ ok: boolean }>("/health");
  assert.equal(apiHealth.ok, true);

  const login = await request(loginPath);
  assert.equal(login.status, 302, `Login endpoint must redirect, got ${login.status}`);
  assert.ok(cookie, "Login did not establish a session cookie");

  const user = await json<{ id: string; email: string }>("/api/me");
  const senders = await json<Array<{ email: string; active: boolean }>>("/api/senders");
  const sender = senders.find((item) => item.active);
  assert.ok(sender, "No active sender is available for the demo account");

  const startAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const subject = `E2E smoke ${Date.now()}`;
  const scheduled = await json<{ count: number; emails: Array<{ id: string }> }>("/api/emails/schedule", {
    method: "POST",
    body: JSON.stringify({
      recipients: ["e2e-recipient@example.com"],
      subject,
      body: "E2E smoke-test message; scheduled for a future time.",
      startAt,
      delayMs: 2000,
      priority: 2,
      sender: sender.email,
    }),
  });
  assert.equal(scheduled.count, 1);
  assert.ok(scheduled.emails[0]?.id);

  const email = await json<{ id: string; status: string; subject: string }>(`/api/emails/${scheduled.emails[0].id}`);
  assert.equal(email.status, "scheduled");
  assert.equal(email.subject, subject);

  const metrics = await json<{ queue: Record<string, number>; emails: Record<string, number> }>("/api/metrics");
  assert.ok(typeof metrics.queue.delayed === "number");
  assert.ok(typeof metrics.emails.scheduled === "number");

  const logout = await request("/auth/logout", { method: "POST" });
  assert.equal(logout.ok, true);

  console.log(JSON.stringify({
    ok: true,
    user: user.email,
    scheduledEmailId: email.id,
    queueDelayed: metrics.queue.delayed,
    note: "The test schedules one future email and does not wait for SMTP delivery.",
  }));
}

main().catch((error) => {
  console.error("E2E smoke test failed", error);
  process.exitCode = 1;
});
