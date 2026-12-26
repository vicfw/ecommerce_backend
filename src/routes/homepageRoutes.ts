import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { homepage } from "../controllers";
import { isAdmin, protect } from "../middlewares";
import { updateHomepageSchema } from "../validation/homepage";

const homepageRoutes = new Hono();

homepageRoutes.get("/", (c) => homepage.getHomepage(c));

homepageRoutes.get("/admin", protect, isAdmin, (c) =>
  homepage.getHomepageAdmin(c)
);

homepageRoutes.put(
  "/",
  protect,
  isAdmin,
  zValidator("json", updateHomepageSchema),
  (c) => homepage.updateHomepage(c)
);

export default homepageRoutes;
