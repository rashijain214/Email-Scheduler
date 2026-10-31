import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { metrics, requestLogging } from "./observability";

test("request logging preserves request IDs and emits completion metadata", () => {
  const request = {
    header: (name: string) => name === "x-request-id" ? "test-request" : undefined,
    method: "GET",
    originalUrl: "/health",
  } as never;
  const responseEmitter = Object.assign(new EventEmitter(), {
    setHeader: (_name: string, value: string) => { assert.equal(value, "test-request"); },
    statusCode: 200,
  });
  const response = responseEmitter as never;
  let nextCalled = false;
  const originalLog = console.log;
  let output = "";
  console.log = (value?: unknown) => { output = String(value); };

  try {
    requestLogging(request, response, () => { nextCalled = true; });
    responseEmitter.emit("finish");
  } finally {
    console.log = originalLog;
  }

  assert.equal(nextCalled, true);
  assert.match(output, /"event":"http_request"/);
  assert.match(output, /"requestId":"test-request"/);
  assert.match(output, /"path":"\/health"/);
});

test("observability counters expose worker activity", () => {
  assert.equal(typeof metrics.workerCompleted, "number");
  assert.equal(typeof metrics.recoveredJobs, "number");
});
