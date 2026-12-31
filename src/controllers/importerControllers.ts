import { and, count, desc, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { db } from "../db";
import {
  importJobsTable,
  importQuarantineTable,
  importRunsTable,
  importSourcesTable,
  type ImportRunMode,
} from "../db/schema/importer";
import { enqueueImportRun } from "../importer/queue";
import { listRegisteredProviders } from "../importer/registry";

export const listImportSources = async (c: Context) => {
  const sources = await db.select().from(importSourcesTable).orderBy(importSourcesTable.id);
  const enriched = await Promise.all(sources.map(async (source) => {
    const [latestRun] = await db.select().from(importRunsTable)
      .where(eq(importRunsTable.sourceKey, source.key))
      .orderBy(desc(importRunsTable.createdAt)).limit(1);
    const [activeRun] = await db.select().from(importRunsTable)
      .where(and(eq(importRunsTable.sourceKey, source.key), inArray(importRunsTable.status, ["queued", "running"])))
      .orderBy(desc(importRunsTable.createdAt)).limit(1);
    const [quarantineCount] = await db.select({ total: count() }).from(importQuarantineTable)
      .where(and(eq(importQuarantineTable.sourceKey, source.key), isNull(importQuarantineTable.resolvedAt)));
    const { enabled, ...publicSource } = source;
    return {
      ...publicSource,
      isActive: enabled,
      latestRun: latestRun ?? null,
      activeRun: activeRun ?? null,
      unresolvedQuarantineCount: Number(quarantineCount?.total ?? 0),
    };
  }));
  return c.json({ success: true, data: { sources: enriched, registeredProviders: listRegisteredProviders() }, message: "Import sources retrieved successfully." });
};

export const updateImportSource = async (c: Context) => {
  const { key } = c.req.param();
  const body = await c.req.json();
  const [existing] = await db.select().from(importSourcesTable).where(eq(importSourcesTable.key, key)).limit(1);
  if (!existing) throw new HTTPException(404, { message: "Import source not found." });

  const { mapping, ...configPatch } = body.config ?? {};
  const [updated] = await db.update(importSourcesTable).set({
    ...(body.name !== undefined ? { name: body.name } : {}),
    ...(body.baseUrl !== undefined ? { baseUrl: body.baseUrl } : {}),
    ...(body.isActive !== undefined ? { enabled: body.isActive } : {}),
    ...(body.markupToman !== undefined ? { markupToman: body.markupToman } : {}),
    ...(body.currencyUnit !== undefined ? { currencyUnit: body.currencyUnit } : {}),
    ...(body.config !== undefined ? { config: { ...existing.config, ...configPatch } } : {}),
    ...(mapping !== undefined ? { fieldMapping: { ...existing.fieldMapping, ...mapping } } : {}),
    updatedAt: new Date(),
  }).where(eq(importSourcesTable.key, key)).returning();
  const { enabled, ...publicSource } = updated;
  return c.json({ success: true, data: { ...publicSource, isActive: enabled }, message: "Import source updated successfully." });
};

export const listImportRuns = async (c: Context) => {
  const sourceKey = c.req.query("sourceKey");
  const parsedLimit = Number(c.req.query("limit") ?? 20);
  const limit = Number.isFinite(parsedLimit) ? Math.min(Math.max(Math.trunc(parsedLimit), 1), 100) : 20;
  const runs = await db.select().from(importRunsTable)
    .where(sourceKey ? eq(importRunsTable.sourceKey, sourceKey) : undefined)
    .orderBy(desc(importRunsTable.createdAt)).limit(limit);
  return c.json({ success: true, data: runs, message: "Import runs retrieved successfully." });
};

const parseId = (raw: string, label: string) => {
  const id = Number(raw);
  if (!Number.isSafeInteger(id) || id < 1) throw new HTTPException(400, { message: `Invalid ${label} id.` });
  return id;
};

export const getImportRun = async (c: Context) => {
  const id = parseId(c.req.param("id"), "run");
  const [run] = await db.select().from(importRunsTable).where(eq(importRunsTable.id, id)).limit(1);
  if (!run) throw new HTTPException(404, { message: "Import run not found." });
  const jobs = await db.select().from(importJobsTable).where(eq(importJobsTable.runId, id)).orderBy(importJobsTable.id);
  return c.json({ success: true, data: { ...run, jobs }, message: "Import run retrieved successfully." });
};

export const triggerImportRun = async (c: Context) => {
  const { sourceKey, mode } = await c.req.json() as { sourceKey: string; mode: ImportRunMode };
  try {
    const run = await enqueueImportRun({ sourceKey, mode, triggeredBy: "manual" });
    return c.json({ success: true, data: run, message: "Import run queued successfully." }, 201);
  } catch (err) {
    const pgCode = (err as { code?: string; cause?: { code?: string } })?.code ?? (err as { cause?: { code?: string } })?.cause?.code;
    if (pgCode === "23505") throw new HTTPException(409, { message: "A sync run is already active for this source." });
    throw new HTTPException(400, { message: err instanceof Error ? err.message : "Failed to enqueue import run." });
  }
};

export const cancelImportRun = async (c: Context) => {
  const id = parseId(c.req.param("id"), "run");
  const canceled = await db.transaction(async (tx) => {
    const [updated] = await tx.update(importRunsTable).set({ status: "canceled", finishedAt: new Date(), error: "Canceled by admin" })
      .where(and(eq(importRunsTable.id, id), inArray(importRunsTable.status, ["queued", "running"]))).returning();
    if (!updated) return null;
    await tx.update(importJobsTable).set({ status: "dead", lastError: "Canceled by admin", lockedUntil: null, lockedBy: null, updatedAt: new Date() })
      .where(and(eq(importJobsTable.runId, id), inArray(importJobsTable.status, ["queued", "running"])));
    return updated;
  });
  if (canceled) return c.json({ success: true, data: canceled, message: "Import run canceled." });
  const [run] = await db.select().from(importRunsTable).where(eq(importRunsTable.id, id)).limit(1);
  if (!run) throw new HTTPException(404, { message: "Import run not found." });
  throw new HTTPException(400, { message: `Cannot cancel a run with status "${run.status}".` });
};

export const listQuarantineItems = async (c: Context) => {
  const sourceKey = c.req.query("sourceKey");
  const resolved = c.req.query("resolved") === "true";
  const parsedLimit = Number(c.req.query("limit") ?? 50);
  const limit = Number.isFinite(parsedLimit) ? Math.min(Math.max(Math.trunc(parsedLimit), 1), 200) : 50;
  const filters = [resolved ? isNotNull(importQuarantineTable.resolvedAt) : isNull(importQuarantineTable.resolvedAt)];
  if (sourceKey) filters.push(eq(importQuarantineTable.sourceKey, sourceKey));
  const items = await db.select().from(importQuarantineTable).where(and(...filters)).orderBy(desc(importQuarantineTable.createdAt)).limit(limit);
  return c.json({ success: true, data: items, message: "Quarantine items retrieved successfully." });
};

export const resolveQuarantineItem = async (c: Context) => {
  const id = parseId(c.req.param("id"), "quarantine");
  const [updated] = await db.update(importQuarantineTable).set({ resolvedAt: new Date() })
    .where(and(eq(importQuarantineTable.id, id), isNull(importQuarantineTable.resolvedAt))).returning();
  if (!updated) {
    const [existing] = await db.select().from(importQuarantineTable).where(eq(importQuarantineTable.id, id)).limit(1);
    if (!existing) throw new HTTPException(404, { message: "Quarantine item not found." });
    return c.json({ success: true, data: existing, message: "Quarantine item already resolved." });
  }
  return c.json({ success: true, data: updated, message: "Quarantine item resolved." });
};
