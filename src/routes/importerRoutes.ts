import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import {
  cancelImportRun,
  getImportRun,
  listImportRuns,
  listImportSources,
  listQuarantineItems,
  resolveQuarantineItem,
  triggerImportRun,
  updateImportSource,
} from "../controllers/importerControllers";
import { isAdmin, protect } from "../middlewares";
import { triggerImportRunSchema, updateImportSourceSchema } from "../validation/importer";

const importerRoutes = new Hono();
importerRoutes.use("*", protect, isAdmin);
importerRoutes.get("/sources", (c) => listImportSources(c));
importerRoutes.patch("/sources/:key", zValidator("json", updateImportSourceSchema), (c) => updateImportSource(c));
importerRoutes.get("/runs", (c) => listImportRuns(c));
importerRoutes.get("/runs/:id", (c) => getImportRun(c));
importerRoutes.post("/runs", zValidator("json", triggerImportRunSchema), (c) => triggerImportRun(c));
importerRoutes.post("/runs/:id/cancel", (c) => cancelImportRun(c));
importerRoutes.get("/quarantine", (c) => listQuarantineItems(c));
importerRoutes.patch("/quarantine/:id/resolve", (c) => resolveQuarantineItem(c));

export default importerRoutes;
