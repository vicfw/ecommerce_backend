import { z } from "zod";

export const couponSchema = z.object({
  code: z.string().min(1),
  type: z.enum(["percent", "fixed"]),
  value: z.number().positive(),
  minCart: z.number().nonnegative().nullable().optional(),
  expiresAt: z.union([z.string(), z.date()]).nullable().optional(),
  active: z.boolean().optional(),
  maxUses: z.number().int().positive().nullable().optional(),
});

export const partialCouponSchema = couponSchema.partial();

export const applyCouponSchema = z.object({
  code: z.string().min(1),
});