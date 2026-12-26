import { z } from "zod";

export const updateUserAdminSchema = z.object({
  isAdmin: z.boolean().optional(),
  point: z.number().int().min(0).optional(),
});

export const changePhoneRequestSchema = z.object({
  phoneNumber: z.string().min(1),
});

export const changePhoneVerifySchema = z.object({
  phoneNumber: z.string().min(1),
  code: z.string().length(4),
});