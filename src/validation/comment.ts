import { z } from "zod";

export const commentSchema = z.object({
  productId: z.number(),
  body: z.string(),
  rating: z.number().int().min(1).max(5),
  image: z.string(),
});