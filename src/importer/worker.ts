import "dotenv/config";
import { Cron } from "croner";
import { eq } from "drizzle-orm";
import { db } from "../db";
import { importSourcesTable } from "../db/schema/importer";
import { logger } from "../lib/logger";
import "./providers";
import {
  claimNextJob,
  completeJob,
  enqueueImportRun,
  failJob,
  refreshRunStatus,
} from "./queue";
import { executeImportJob } from "./runner";

const WORKER_ID = `worker-${process.pid}-${crypto.randomUUID().slice(0, 8)}`;
const IDLE_POLL_MS = 2000;
const TIMEZONE = "Asia/Tehran";
let shuttingDown = false;
const activeCrons: Cron[] = [];

const scheduleSourceCrons = async () => {
  const sources = await db
    .select()
    .from(importSourcesTable)
    .where(eq(importSourcesTable.enabled, true));
  for (const source of sources) {
    const cron =
      typeof source.config?.priceStockCron === "string"
        ? source.config.priceStockCron
        : "0 8,20 * * *";
    const job = new Cron(cron, { timezone: TIMEZONE }, async () => {
      try {
        const run = await enqueueImportRun({
          sourceKey: source.key,
          mode: "price_stock",
          triggeredBy: "cron",
        });
        logger.info(
          { sourceKey: source.key, runId: run.id, cron },
          "importer_cron_enqueued",
        );
      } catch (error) {
        logger.warn(
          {
            sourceKey: source.key,
            err: error instanceof Error ? error.message : String(error),
          },
          "importer_cron_skipped",
        );
      }
    });
    activeCrons.push(job);
    logger.info(
      { sourceKey: source.key, cron, nextRun: job.nextRun()?.toISOString() },
      "importer_cron_scheduled",
    );
  }
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const pollLoop = async () => {
  logger.info({ workerId: WORKER_ID }, "importer_worker_started");
  while (!shuttingDown) {
    try {
      const job = await claimNextJob(WORKER_ID);
      if (!job) {
        await sleep(IDLE_POLL_MS);
        continue;
      }
      logger.info(
        {
          workerId: WORKER_ID,
          jobId: job.id,
          runId: job.runId,
          type: job.jobType,
        },
        "importer_job_claimed",
      );
      try {
        await executeImportJob(job);
        await completeJob(job.id);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        logger.error(
          { jobId: job.id, runId: job.runId, type: job.jobType, err: message },
          "importer_job_failed",
        );
        await failJob(job, message);
      }
      await refreshRunStatus(job.runId);
    } catch (error) {
      logger.error(
        { err: error instanceof Error ? error.message : String(error) },
        "importer_worker_loop_error",
      );
      await sleep(IDLE_POLL_MS);
    }
  }
};

const shutdown = () => {
  logger.info({ workerId: WORKER_ID }, "importer_worker_shutting_down");
  shuttingDown = true;
  for (const cron of activeCrons) cron.stop();
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

await scheduleSourceCrons();
await pollLoop();
