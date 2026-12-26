import { z } from "zod";

export const cartSchema = z.object({
  increment: z.boolean(),
  productId: z.number(),
});

export const anonCartSchema = z.object({
  increment: z.boolean(),
  productId: z.number(),
  anonCartId: z.string().optional(),
});

export const anonCartMatchSchema = z.object({
  userId: z.number(),
});