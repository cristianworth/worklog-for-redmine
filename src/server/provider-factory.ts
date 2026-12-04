import { createBusinessmapClient, readBusinessmapConfig } from "./businessmap";
import {
  createMisconfiguredProvider,
  ProviderError,
  readProviderId,
  type TimeTrackingProvider,
} from "./provider";
import { createRedmineClient, readRedmineConfig } from "./redmine";

export function createProviderFromEnv(
  env: NodeJS.ProcessEnv,
  injectedRequest?: typeof fetch,
  onConfigError?: (error: ProviderError) => void,
): TimeTrackingProvider {
  let providerId: "redmine" | "businessmap";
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
  if (providerId === "businessmap") {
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
