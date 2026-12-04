import https from "node:https";

// This transport is opt-in; writes stay within the configured time-entry endpoints.
export function certificateExceptionRequest(
  baseUrl: string,
  options?: {
    createPath?: string;
    allowDelete?: boolean;
    label?: string;
  },
): typeof fetch {
  const origin = new URL(baseUrl).origin;
  const createPath = new URL(
    options?.createPath ?? "time_entries.json",
    baseUrl,
  ).pathname;
  const allowDelete = options?.allowDelete ?? true;
  const label = options?.label ?? "Redmine";
  const entryPrefix = new URL("time_entries/", baseUrl).pathname;
  return async (input, requestOptions) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const isAllowedGet = requestOptions?.method === "GET" && !requestOptions.body;
    const isAllowedPost =
      requestOptions?.method === "POST" &&
      url.pathname === createPath &&
      !url.search &&
      typeof requestOptions.body === "string";
    const isAllowedDelete =
      allowDelete &&
      requestOptions?.method === "DELETE" &&
      !requestOptions.body &&
      !url.search &&
      url.pathname.startsWith(entryPrefix) &&
      /^[1-9]\d*\.json$/.test(url.pathname.slice(entryPrefix.length)) &&
      Number.isSafeInteger(Number(url.pathname.slice(entryPrefix.length, -5)));
    if (
      url.protocol !== "https:" ||
      url.origin !== origin ||
      url.username ||
      url.password ||
      !(isAllowedGet || isAllowedPost || isAllowedDelete)
    ) {
      throw new Error(
        allowDelete
          ? `A exceção de certificado permite somente consultas, criação e exclusão de horas no ${label} configurado.`
          : `A exceção de certificado permite somente consultas e criação de horas no ${label} configurado.`,
      );
    }
    return new Promise<Response>((resolve, reject) => {
      const request = https.request(
        url,
        {
          method: requestOptions.method,
          headers: Object.fromEntries(new Headers(requestOptions.headers)),
          signal: requestOptions.signal ?? undefined,
          // No global agent or process-wide TLS settings are changed; redirects are never followed.
          agent: false,
          rejectUnauthorized: false,
        },
        (incoming) => {
          try {
            const headers = new Headers();
            for (let i = 0; i < incoming.rawHeaders.length; i += 2) {
              headers.append(
                incoming.rawHeaders[i],
                incoming.rawHeaders[i + 1],
              );
            }
            const status = incoming.statusCode ?? 502;
            const empty = [204, 205, 304].includes(status);
            if (empty) incoming.resume();
            let closed = false;
            const body = empty
              ? null
              : new ReadableStream<Uint8Array>({
                  start(controller) {
                    incoming.pause();
                    incoming.on("data", (chunk: Buffer) => {
                      if (closed) return;
                      controller.enqueue(chunk);
                      if ((controller.desiredSize ?? 0) <= 0) incoming.pause();
                    });
                    incoming.on("end", () => {
                      if (!closed) {
                        closed = true;
                        controller.close();
                      }
                    });
                    incoming.on("error", (error) => {
                      if (!closed) {
                        closed = true;
                        controller.error(error);
                      }
                    });
                  },
                  pull() {
                    incoming.resume();
                  },
                  cancel() {
                    closed = true;
                    incoming.destroy();
                  },
                });
            resolve(new Response(body, { status, headers }));
          } catch (error) {
            incoming.destroy();
            reject(error);
          }
        },
      );
      request.on("error", reject);
      request.end(requestOptions.body ?? undefined);
    });
  };
}
