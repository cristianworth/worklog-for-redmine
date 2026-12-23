import { createBusinessmapClient, readBusinessmapConfig } from "./businessmap";
import {
  createMisconfiguredProvider,
  ProviderError,
  readProviderId,
  toPublicProviderMetadata,
  type ProviderId,
  type ProviderRegistry,
  type TimeTrackingProvider,
} from "./provider";
import { createRedmineClient, readRedmineConfig } from "./redmine";

function buildRedmineProvider(
  env: NodeJS.ProcessEnv,
  injectedRequest?: typeof fetch,
  onConfigError?: (error: ProviderError) => void,
): TimeTrackingProvider {
  try {
    return createRedmineClient(readRedmineConfig(env), injectedRequest);
  } catch (error) {
    if (!(error instanceof ProviderError)) throw error;
    onConfigError?.(error);
    return createMisconfiguredProvider(
      "redmine",
      "Redmine",
      { remoteDeletion: true },
      error,
    );
  }
}

function buildBusinessmapProvider(
  env: NodeJS.ProcessEnv,
  injectedRequest?: typeof fetch,
  onConfigError?: (error: ProviderError) => void,
): TimeTrackingProvider {
  try {
    return createBusinessmapClient(readBusinessmapConfig(env), injectedRequest);
  } catch (error) {
    if (!(error instanceof ProviderError)) throw error;
    onConfigError?.(error);
    return createMisconfiguredProvider(
      "businessmap",
      "Businessmap",
      { remoteDeletion: false },
      error,
    );
  }
}

export function createProviderFromEnv(
  env: NodeJS.ProcessEnv,
  injectedRequest?: typeof fetch,
  onConfigError?: (error: ProviderError) => void,
): TimeTrackingProvider {
  let providerId: ProviderId;
  try {
    providerId = readProviderId(env);
  } catch (error) {
    if (!(error instanceof ProviderError)) throw error;
    onConfigError?.(error);
    return createMisconfiguredProvider(
      "redmine",
      "Redmine",
      { remoteDeletion: true },
      error,
    );
  }
  return providerId === "businessmap"
    ? buildBusinessmapProvider(env, injectedRequest, onConfigError)
    : buildRedmineProvider(env, injectedRequest, onConfigError);
}

export function createProviderRegistryFromEnv(
  env: NodeJS.ProcessEnv,
  options?: {
    preferredProvider?: ProviderId | null;
    injectedRequest?: typeof fetch;
    onConfigError?: (error: ProviderError) => void;
  },
): ProviderRegistry {
  const redmine = buildRedmineProvider(
    env,
    options?.injectedRequest,
    options?.onConfigError,
  );
  const businessmap = buildBusinessmapProvider(
    env,
    options?.injectedRequest,
    options?.onConfigError,
  );
  let activeProvider: TimeTrackingProvider;
  if (options?.preferredProvider) {
    activeProvider =
      options.preferredProvider === "businessmap" ? businessmap : redmine;
  } else {
    try {
      const fallbackId = readProviderId(env);
      activeProvider = fallbackId === "businessmap" ? businessmap : redmine;
    } catch (error) {
      if (!(error instanceof ProviderError)) throw error;
      options?.onConfigError?.(error);
      activeProvider = createMisconfiguredProvider(
        "redmine",
        "Redmine",
        { remoteDeletion: true },
        error,
      );
    }
  }
  return {
    active: () => activeProvider,
    availableProviders: () => [
      toPublicProviderMetadata(redmine),
      toPublicProviderMetadata(businessmap),
    ],
    switchTo: (id) => {
      activeProvider = id === "businessmap" ? businessmap : redmine;
      return activeProvider;
    },
  };
}
