import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "../db";
import {
  importJobsTable,
  importRunsTable,
  importSourcesTable,
  type ImportJobType,
  type ImportRunMode,
} from "../db/schema/importer";
import { alertRunFinished } from "./alerts";

export type ClaimedJob = {
  id: number;
  runId: number;
  sourceKey: string;
  jobType: ImportJobType;
  payload: Record<string, unknown>;
  attempts: number;
  maxAttempts: number;
};

export const enqueueImportRun = async (params: {
  sourceKey: string;
  mode: ImportRunMode;
  triggeredBy?: "manual" | "cron";
}) => {
  const [source] = await db.select().from(importSourcesTable)
    .where(eq(importSourcesTable.key, params.sourceKey)).limit(1);
  if (!source) throw new Error(`Import source "${params.sourceKey}" not found`);
  if (!source.enabled) throw new Error(`Import source "${params.sourceKey}" is disabled`);

  return db.transaction(async (tx) => {
    const [run] = await tx.insert(importRunsTable).values({
      sourceKey: params.sourceKey,
      mode: params.mode,
      triggeredBy: params.triggeredBy ?? "manual",
      status: "queued",
    }).returning();
    const firstJob: { jobType: ImportJobType; payload: Record<string, unknown> } =
      params.mode === "price_stock"
        ? { jobType: "reconcile_stock", payload: {} }
        : params.mode === "categories_only"
          ? { jobType: "sync_categories", payload: { chainFullSync: false } }
          : { jobType: "sync_categories", payload: { chainFullSync: true } };
    await tx.insert(importJobsTable).values({
      runId: run.id, sourceKey: params.sourceKey, jobType: firstJob.jobType,
      payload: firstJob.payload, status: "queued",
    });
    return run;
  });
};

export const enqueueFollowupJobs = async (
  runId: number,
  sourceKey: string,
  jobs: Array<{ jobType: ImportJobType; payload: Record<string, unknown> }>,
) => {
  if (!jobs.length) return;
  await db.insert(importJobsTable).values(jobs.map((job) => ({
    runId, sourceKey, jobType: job.jobType, payload: job.payload, status: "queued" as const,
  })));
};

export const claimNextJob = async (workerId: string, leaseSeconds = 300): Promise<ClaimedJob | null> => {
  return db.transaction(async (tx) => {
    const result = await tx.execute(sql`
      UPDATE import_jobs
      SET status = 'running', locked_by = ${workerId},
          locked_until = NOW() + (${leaseSeconds} * INTERVAL '1 second'),
          attempts = attempts + 1, updated_at = NOW()
      WHERE id = (
        SELECT id FROM import_jobs
        WHERE (status = 'queued' AND run_after <= NOW())
           OR (status = 'running' AND locked_until < NOW())
        ORDER BY id ASC FOR UPDATE SKIP LOCKED LIMIT 1
      )
      RETURNING id, run_id, source_key, type, payload, attempts, max_attempts
    `);
    const row = (result.rows as Array<Record<string, unknown>>)[0];
    if (!row) return null;
    await tx.update(importRunsTable)
      .set({ status: "running", startedAt: sql`COALESCE(started_at, NOW())` })
      .where(and(eq(importRunsTable.id, Number(row.run_id)), eq(importRunsTable.status, "queued")));
    return {
      id: Number(row.id), runId: Number(row.run_id), sourceKey: String(row.source_key),
      jobType: row.type as ImportJobType,
      payload: (row.payload as Record<string, unknown>) ?? {},
      attempts: Number(row.attempts), maxAttempts: Number(row.max_attempts),
    };
  });
};

export const completeJob = async (jobId: number) => {
  await db.update(importJobsTable).set({
    status: "completed", lockedBy: null, lockedUntil: null, updatedAt: new Date(),
  }).where(eq(importJobsTable.id, jobId));
};

export const failJob = async (job: ClaimedJob, errorMessage: string) => {
  const dead = job.attempts >= job.maxAttempts;
  const backoffSeconds = Math.min(30 * 2 ** Math.max(0, job.attempts - 1), 1800);
  await db.update(importJobsTable).set({
    status: dead ? "dead" : "queued", lastError: errorMessage,
    lockedBy: null, lockedUntil: null,
    runAfter: dead ? new Date() : new Date(Date.now() + backoffSeconds * 1000),
    updatedAt: new Date(),
  }).where(eq(importJobsTable.id, job.id));
  if (dead) {
    await db.update(importRunsTable).set({
      failedItems: sql`${importRunsTable.failedItems} + 1`,
      error: errorMessage.slice(0, 500),
    }).where(eq(importRunsTable.id, job.runId));
  }
};

export const refreshRunStatus = async (runId: number) => {
  const remaining = await db.select({ id: importJobsTable.id }).from(importJobsTable)
    .where(and(eq(importJobsTable.runId, runId), inArray(importJobsTable.status, ["queued", "running"])))
    .limit(1);
  if (remaining.length) return;
  const deadJobs = await db.select({ lastError: importJobsTable.lastError }).from(importJobsTable)
    .where(and(eq(importJobsTable.runId, runId), eq(importJobsTable.status, "dead")));
  const status = deadJobs.length ? "failed" : "completed";
  const now = new Date();
  const [run] = await db.update(importRunsTable).set({
    status, finishedAt: now,
    ...(deadJobs[0]?.lastError ? { error: deadJobs[0].lastError.slice(0, 500) } : {}),
  }).where(and(eq(importRunsTable.id, runId), inArray(importRunsTable.status, ["queued", "running"]))).returning();
  if (run && status === "completed") {
    await db.update(importSourcesTable).set({ updatedAt: now }).where(eq(importSourcesTable.key, run.sourceKey));
  }
  if (run) {
    alertRunFinished(run);
  }
};
