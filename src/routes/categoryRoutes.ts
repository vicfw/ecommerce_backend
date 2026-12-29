import { Hono } from "hono";
import { category } from "../controllers";
import { isAdmin, protect } from "../middlewares";
import { zValidator } from "@hono/zod-validator";
import {
  childCategorySchema,
  leafCategorySchema,
  parentCategorySchema,
  subchildCategorySchema,
  updateCategorySchema,
} from "../validation/category";

const categories = new Hono();

// get all categories
categories.get("/", (c) => category.getCategories(c));

// Get categories by level
categories.get("/level/:level", (c) => category.getCategoriesByLevel(c));

// Get category by slug (must be before /:id)
categories.get("/slug/:slug", (c) => category.getCategoryBySlug(c));

// Get category full path (category → parent → grandparent)
categories.get("/:id/path", (c) => category.getCategoryFullPath(c));

// Get categories by id
categories.get("/:id", (c) => category.getCategoriesById(c));

// Create parent category (level 1)
categories.post(
  "/parent",
  protect,
  isAdmin,
  zValidator("json", parentCategorySchema),
  (c) => category.createParentCategory(c),
);

// Create child category (level 2)
categories.post(
  "/child",
  protect,
  isAdmin,
  zValidator("json", childCategorySchema),
  (c) => category.createChildCategory(c),
);

// Create subchild category (level 3)
categories.post(
  "/subchild",
  protect,
  isAdmin,
  zValidator("json", subchildCategorySchema),
  (c) => category.createSubChildCategory(c),
);

// Create leaf category (level 4)
categories.post(
  "/leaf",
  protect,
  isAdmin,
  zValidator("json", leafCategorySchema),
  (c) => category.createLeafCategory(c),
);

categories.delete("/all", protect, isAdmin, (c) =>
  category.deleteAllCategories(c),
);

categories.delete("/:id", protect, isAdmin, (c) => category.deleteCategory(c));

categories.patch(
  "/:id",
  protect,
  isAdmin,
  zValidator("json", updateCategorySchema),
  (c) => category.updateCategory(c),
);

export default categories;
