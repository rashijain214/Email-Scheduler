import { pool } from "./db";
export async function notifyRateLimit(userId: string, sender: string) {
  const result = await pool.query("SELECT slack_token FROM users WHERE id=$1", [userId]);
  const token = result.rows[0]?.slack_token;
  if (!token) return;
  await fetch("https://slack.com/api/chat.postMessage", {
    method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ channel: "alerts", text: `Hourly email limit reached for ${sender}. Jobs were moved to the next available window.` }),
  });
}
