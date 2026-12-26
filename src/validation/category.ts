import { z } from "zod";

export const parentCategorySchema = z.object({
  name: z.string().min(1, "Name is required"),
  slug: z.string().min(1, "Slug is required"),
  description: z.string().optional(),
  parentImage: z.string().optional(),
  parentBanner: z.string().optional(),
  isActive: z.boolean().optional(),
  sortOrder: z.number().optional(),
});

// Shared schema for nested categories (levels 2, 3, 4)
const nestedCategorySchema = z.object({
  name: z.string().min(1, "Name is required"),
  slug: z.string().min(1, "Slug is required"),
  description: z.string().optional(),
  parentId: z.number().positive("Valid parent ID is required"),
  image: z.string().optional(),
  color: z.string().optional(),
  icon: z.string().optional(),
  isActive: z.boolean().optional(),
  sortOrder: z.number().optional(),
});

// Child (level 2), Subchild (level 3), Leaf (level 4)
export const childCategorySchema = nestedCategorySchema;
export const subchildCategorySchema = nestedCategorySchema;
export const leafCategorySchema = nestedCategorySchema;

export const updateCategorySchema = z.object({
  name: z.string().min(1).optional(),
  slug: z.string().min(1).optional(),
  description: z.string().optional(),
  parentImage: z.string().optional(),
  parentBanner: z.string().optional(),
  image: z.string().optional(),
  color: z.string().optional(),
  icon: z.string().optional(),
  parentId: z.number().positive().optional(),
  isActive: z.boolean().optional(),
  sortOrder: z.number().optional(),
});
