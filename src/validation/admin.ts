import { z } from "zod";

export const adminLoginSchema = z.object({
  phoneNumber: z.string().min(1),
  code: z.string().length(4),
});

export const adminRequestOtpSchema = z.object({
  phoneNumber: z.string().min(1),
});