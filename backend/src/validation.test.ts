import assert from "node:assert/strict";
import test from "node:test";
import { scheduleEmailSchema, updateEmailSchema, validationMessage } from "./validation";

test("schedule schema accepts a future scheduled email and applies defaults", () => {
  const result = scheduleEmailSchema.safeParse({
    recipients: ["lead@example.com"],
    subject: "Follow up",
    body: "Hello",
    startAt: new Date(Date.now() + 60_000).toISOString(),
  });

  assert.equal(result.success, true);
  if (result.success) {
    assert.equal(result.data.delayMs, 2000);
    assert.equal(result.data.priority, 2);
    assert.equal(result.data.recipients[0], "lead@example.com");
  }
});

test("schedule schema rejects past dates and invalid recipients", () => {
  const result = scheduleEmailSchema.safeParse({
    recipients: ["not-an-email"],
    subject: "Subject",
    body: "Body",
    startAt: new Date(Date.now() - 120_000).toISOString(),
  });

  assert.equal(result.success, false);
  if (!result.success) {
    const message = validationMessage(result.error);
    assert.match(message, /recipients/);
    assert.match(message, /startAt/);
  }
});

test("update schema rejects empty updates", () => {
  const result = updateEmailSchema.safeParse({});
  assert.equal(result.success, false);
  if (!result.success) assert.match(validationMessage(result.error), /At least one field is required/);
});
