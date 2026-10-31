import { z } from "zod";

const emailAddress = z.string().trim().email();

export const scheduleEmailSchema = z.object({
  recipients: z.array(emailAddress).min(1).max(10_000),
  subject: z.string().trim().min(1).max(998),
  body: z.string().min(1).max(100_000),
  startAt: z.string().datetime({ offset: true }).or(z.string().datetime({ local: true })),
  delayMs: z.number().finite().int().min(0).max(86_400_000).optional().default(2000),
  hourlyLimit: z.number().finite().int().min(1).max(100_000).optional(),
  priority: z.number().finite().int().min(1).max(3).optional().default(2),
  sender: emailAddress.optional().default("olive.brown@ethereal.email"),
}).superRefine((value, context) => {
  if (new Date(value.startAt).getTime() < Date.now() - 60_000) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["startAt"], message: "startAt must be in the future" });
  }
});

export const updateEmailSchema = z.object({
  subject: z.string().trim().min(1).max(998).optional(),
  body: z.string().min(1).max(100_000).optional(),
  scheduledAt: z.string().datetime({ offset: true }).or(z.string().datetime({ local: true })).optional(),
}).refine((value) => Object.keys(value).length > 0, { message: "At least one field is required" });

export function validationMessage(error: z.ZodError) {
  return error.issues.map((issue) => `${issue.path.join(".") || "request"}: ${issue.message}`).join("; ");
}
