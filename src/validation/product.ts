import { z } from "zod";

export const productSchema = z.object({
  prName: z.string().min(1),
  enName: z.string().min(1),
  price: z.number().nonnegative(),
  description: z.string(),
  quantity: z.number().int().nonnegative(),
  images: z.array(z.string()).min(1, "At least one image is required"),
  badges: z.array(z.number()).optional(),
  weight: z.number().nonnegative().optional(),
  discount: z.number().nonnegative().optional(),
  categoryId: z.number().int().positive(),
  brandId: z.number().int().positive().nullish(),
  colorImageIds: z.array(z.number().int().positive()).optional(),
  defaultColorImage: z.string().optional(),
});

export const partialProductSchema = productSchema.partial();