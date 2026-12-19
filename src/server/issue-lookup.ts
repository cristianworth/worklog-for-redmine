import { ProviderError, type TimeTrackingProvider } from "./provider";

// Each instance belongs to one configured client or dynamic registry. Nothing is persisted or shared across accounts.
export function createIssueLookup(
  providerOrGet:
    | Pick<TimeTrackingProvider, "issue">
    | (() => Pick<TimeTrackingProvider, "issue">),
) {
  type Issue = Awaited<ReturnType<TimeTrackingProvider["issue"]>>;
  const cache = new Map<string, { expiresAt: number; result: Promise<Issue> }>();
  const resolveProvider =
    typeof providerOrGet === "function" ? providerOrGet : () => providerOrGet;

  function lookup(
    code: string,
    refresh = false,
    provider: Pick<TimeTrackingProvider, "issue"> = resolveProvider(),
  ): Promise<Issue> {
    if (!/^[1-9]\d*$/.test(code) || !Number.isSafeInteger(Number(code)))
      return Promise.reject(
        new ProviderError(
          "invalid_issue",
          "Informe um código de tarefa inteiro e positivo.",
          400,
        ),
      );
    const previous = cache.get(code);
    if (!refresh && previous && previous.expiresAt > Date.now()) {
      cache.delete(code);
      cache.set(code, previous);
      return previous.result;
    }
    const value = {
      expiresAt: Date.now() + 10 * 60 * 1000,
      result: null! as Promise<Issue>,
    };
    value.result = provider.issue(code)
      .then((issue) => {
        value.expiresAt = Date.now() + 10 * 60 * 1000;
        return issue;
      })
      .catch((error) => {
        if (cache.get(code) === value) cache.delete(code);
        throw error;
      });
    cache.delete(code);
    cache.set(code, value);
    if (cache.size > 500) cache.delete(cache.keys().next().value!);
    return value.result;
  }

  lookup.clear = () => {
    cache.clear();
  };

  return lookup;
}
