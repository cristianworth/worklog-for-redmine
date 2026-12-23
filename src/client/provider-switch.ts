import type { ProviderId, SubmissionRecord } from "../shared/submissions";
import type { SubmissionBatch } from "../shared/batches";
import type { ConnectionStatus, WorklogDataAccess } from "./data-access";

export interface ProviderSwitchGuardInput {
  saving?: boolean;
  hasOpenReview?: boolean;
  hasActiveSubmission?: boolean;
  hasUnsavedCatalog?: boolean;
}

/**
 * Returns the user-facing reason why provider switching is blocked in the UI,
 * or null when switching is allowed.
 */
export function providerSwitchBlockReason(
  input: ProviderSwitchGuardInput,
): string | null {
  if (input.hasActiveSubmission) {
    return "Há um envio ou lote em andamento. Aguarde a conclusão antes de trocar de provedor.";
  }
  if (input.hasOpenReview) {
    return "Feche a revisão aberta antes de trocar de provedor.";
  }
  if (input.saving) {
    return "Há uma gravação em andamento. Aguarde a conclusão antes de trocar de provedor.";
  }
  if (input.hasUnsavedCatalog) {
    return "Salve ou descarte as alterações no catálogo de atividades antes de trocar de provedor.";
  }
  return null;
}

export function hasActiveSubmissionState(
  receipts: Record<string, SubmissionRecord>,
  batches: SubmissionBatch[],
): boolean {
  return (
    Object.values(receipts).some((record) => record.state === "sending") ||
    batches.some((batch) => batch.state === "running")
  );
}

/**
 * Executes a guarded provider switch on local data access and reloads the
 * active provider's activity catalog without letting stale revisions win.
 */
export async function executeProviderSwitch(
  data: WorklogDataAccess,
  nextProvider: ProviderId,
  guard: ProviderSwitchGuardInput,
): Promise<{ status: ConnectionStatus; catalog: Awaited<ReturnType<WorklogDataAccess["readActivities"]>> }> {
  if (data.mode !== "local" || !data.switchProvider) {
    throw new Error("A troca de provedor está disponível apenas no modo local.");
  }
  const blocked = providerSwitchBlockReason(guard);
  if (blocked) {
    throw new Error(blocked);
  }
  const status = await data.switchProvider(nextProvider);
  const catalog = await data.readActivities();
  return { status, catalog };
}
