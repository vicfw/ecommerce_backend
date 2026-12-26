import { z } from "zod";

export const brandSchema = z.object({
  name: z.string(),
  engName: z.string(),
  slug: z.string(),
});

export const partialBrandSchema = brandSchema.partial();