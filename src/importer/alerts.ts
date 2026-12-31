import { logger } from "../lib/logger";
import { sendTelegramMessage } from "../utils/lowStockAlert";

const safeNotify = (text: string) => {
  void sendTelegramMessage(text).catch((err) => {
    logger.error({ err }, "importer_telegram_alert_failed");
  });
};

export const alertSchemaDrift = (params: {
  sourceKey: string;
  oldFingerprint: string;
  newFingerprint: string;
}) => {
  safeNotify(
    `⚠️ Importer schema drift on "${params.sourceKey}"\n` +
      `Old: ${params.oldFingerprint}\n` +
      `New: ${params.newFingerprint}\n` +
      `Check the supplier API response and quarantine table.`
  );
};

export const alertMassDeactivationBlocked = (params: {
  sourceKey: string;
  runId?: number | null;
  wouldDeactivate: number;
  activeCount: number;
}) => {
  safeNotify(
    `🛑 Mass deactivation BLOCKED on "${params.sourceKey}"` +
      (params.runId ? ` (run #${params.runId})` : "") +
      `\nAttempted to deactivate ${params.wouldDeactivate}/${params.activeCount} active products (>30% guard).`
  );
};

export const alertRunFinished = (run: {
  id: number;
  sourceKey: string;
  mode: string;
  status: string;
  createdItems: number;
  updatedItems: number;
  deactivatedItems: number;
  quarantinedItems: number;
  failedItems: number;
  error?: string | null;
}) => {
  const isFailure = run.status === "failed" || run.failedItems > 0;
  const hasQuarantine = run.quarantinedItems > 0;
  const isFullComplete = run.mode === "full" && run.status === "completed";

  if (!isFailure && !hasQuarantine && !isFullComplete) return;

  const icon = isFailure ? "❌" : hasQuarantine ? "⚠️" : "✅";
  const lines = [
    `${icon} Importer run #${run.id} (${run.sourceKey} · ${run.mode}) ${run.status}`,
    `Created: ${run.createdItems} | Updated: ${run.updatedItems} | Deactivated: ${run.deactivatedItems} | Quarantined: ${run.quarantinedItems}`,
  ];

  if (run.error) lines.push(`Error: ${run.error}`);
  safeNotify(lines.join("\n"));
};
