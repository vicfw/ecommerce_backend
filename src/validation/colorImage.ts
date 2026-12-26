import { z } from "zod";

export const colorImageSchema = z.object({
  name: z.string().min(1),
  colorImage: z.string().min(1),
  images: z.array(z.string()).min(1, "At least one image is required"),
  productId: z.number().int().positive().nullish(),
});

export const partialColorImageSchema = colorImageSchema.partial();