import { randomUUID } from "node:crypto";
import type { Request, Response, NextFunction } from "express";

export const metrics = {
  workerCompleted: 0,
  workerFailed: 0,
  rateLimited: 0,
  recoveryRuns: 0,
  recoveredStuck: 0,
  recoveredJobs: 0,
};

export function requestLogging(req: Request, res: Response, next: NextFunction) {
  const requestId = req.header("x-request-id") ?? randomUUID();
  const startedAt = Date.now();
  res.setHeader("x-request-id", requestId);
  res.on("finish", () => {
    console.log(JSON.stringify({
      event: "http_request",
      requestId,
      method: req.method,
      path: req.originalUrl,
      status: res.statusCode,
      durationMs: Date.now() - startedAt,
    }));
  });
  next();
}

export function logError(event: string, error: unknown, fields: Record<string, unknown> = {}) {
  console.error(JSON.stringify({
    event,
    ...fields,
    error: error instanceof Error ? error.message : String(error),
  }));
}
