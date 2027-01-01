import type { ProviderId, SubmissionSnapshot } from "../shared/submissions";

export type { ProviderId };

export interface ProviderCapabilities {
  readonly remoteDeletion: boolean;
}

export interface ProviderStatus {
  configured: boolean;
  hasApiKey: boolean;
  certificateException: boolean;
}

export interface PublicProviderMetadata {
  id: ProviderId;
  label: string;
  configured: boolean;
  hasApiKey: boolean;
  certificateException: boolean;
  capabilities: ProviderCapabilities;
}

export interface ProviderRegistry {
  active(): TimeTrackingProvider;
  availableProviders(): PublicProviderMetadata[];
  switchTo?(id: ProviderId): TimeTrackingProvider;
}

export function toPublicProviderMetadata(
  provider: TimeTrackingProvider,
): PublicProviderMetadata {
  const status = provider.status();
  return {
    id: provider.id,
    label: provider.label,
    configured: Boolean(status.configured),
    hasApiKey: Boolean(status.hasApiKey),
    certificateException: Boolean(status.certificateException),
    capabilities: { ...provider.capabilities },
  };
}

export interface ProviderIssue {
  id: number;
  subject: string;
  status: { id: number; name: string };
  project: { id: number; name: string };
}

export interface ProviderActivityOption {
  id: number;
  name: string;
}

export interface ProviderAccount {
  id: number;
  scope: string;
}

export interface TimeEntryInspection {
  result: "matched" | "missing" | "different";
  createdAt: string | null;
  mismatches?: string[];
}

export interface TimeEntryCreationResult {
  state: "confirmed" | "rejected" | "uncertain";
  remoteCreatedAt?: string | null;
  remoteId: number | null;
  message: string;
}

export type TimeEntryDeletionResult = "deleted" | "rejected" | "uncertain";

export class ProviderError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status = 502,
  ) {
    super(message);
  }
}

export interface TimeTrackingProvider {
  readonly id: ProviderId;
  readonly label: string;
  readonly capabilities: ProviderCapabilities;
  status(): ProviderStatus;
  check(): Promise<{ authenticated: true }>;
  account(): Promise<ProviderAccount>;
  issue(id: string): Promise<ProviderIssue>;
  availableActivities(projectId: number): Promise<ProviderActivityOption[] | null>;
  existingTimeEntries(snapshot: SubmissionSnapshot): Promise<number[]>;
  inspectTimeEntry(id: number, snapshot: SubmissionSnapshot): Promise<TimeEntryInspection>;
  createTimeEntry(snapshot: SubmissionSnapshot): Promise<TimeEntryCreationResult>;
  deleteTimeEntry(id: number): Promise<TimeEntryDeletionResult>;
  validateSnapshot?(snapshot: SubmissionSnapshot): string | null;
}

export function readProviderId(env: NodeJS.ProcessEnv): ProviderId {
  const raw = env.WORKLOG_PROVIDER?.trim().toLowerCase() ?? "";
  if (!raw || raw === "redmine") return "redmine";
  if (raw === "businessmap") return "businessmap";
  throw new ProviderError(
    "configuration",
    "WORKLOG_PROVIDER deve ser redmine ou businessmap.",
    503,
  );
}

export function createMisconfiguredProvider(
  id: ProviderId,
  label: string,
  capabilities: ProviderCapabilities,
  configurationError: ProviderError,
): TimeTrackingProvider {
  const fail = async (): Promise<never> => {
    throw configurationError;
  };
  return {
    id,
    label,
    capabilities,
    status: () => ({
      configured: false,
      hasApiKey: false,
      certificateException: false,
    }),
    check: fail,
    account: fail,
    issue: fail,
    availableActivities: fail,
    existingTimeEntries: fail,
    inspectTimeEntry: fail,
    createTimeEntry: fail,
    deleteTimeEntry: fail,
  };
}
