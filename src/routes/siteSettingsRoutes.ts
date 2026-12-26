import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { siteSettings } from "../controllers";
import { isAdmin, protect } from "../middlewares";
import { updateSiteSettingsSchema } from "../validation/siteSettings";

const siteSettingsRoutes = new Hono();

siteSettingsRoutes.get("/", (c) => siteSettings.getSiteSettings(c));

siteSettingsRoutes.get("/admin", protect, isAdmin, (c) =>
  siteSettings.getSiteSettingsAdmin(c)
);

siteSettingsRoutes.put(
  "/",
  protect,
  isAdmin,
  zValidator("json", updateSiteSettingsSchema),
  (c) => siteSettings.updateSiteSettings(c)
);

export default siteSettingsRoutes;
