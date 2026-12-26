import { z } from "zod";

export const createReturnRequestSchema = z.object({
  orderId: z.number().int().positive(),
  reason: z.string().min(1).max(2000),
});

export const updateReturnRequestSchema = z.object({
  status: z.enum(["approved", "rejected"]),
});