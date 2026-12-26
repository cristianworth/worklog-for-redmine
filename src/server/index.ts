import { createServer as createHttpServer } from "node:http";
import type { ViteDevServer } from "vite";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import express from "express";
import { createApp, handleErrors } from "./app";
import { openDraftStore } from "./storage";
import { applicationIdentity } from "./runtime-info.mjs";
import { createProviderRegistryFromEnv } from "./provider-factory";

const root = fileURLToPath(new URL("../../", import.meta.url));
const envPath = join(root, ".env");
if (existsSync(envPath)) process.loadEnvFile(envPath);
const port = Number(process.env.PORT ?? 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535)
  throw new Error("PORT deve ser uma porta válida.");
mkdirSync(join(root, "data"), { recursive: true });
const store = openDraftStore(join(root, "data", "worklog.sqlite"));
mkdirSync(join(root, "backups"), { recursive: true });
await store.migrateActivities(
  join(
    root,
    "backups",
    `before-global-activities-${new Date().toISOString().replace(/[:.]/g, "-")}.sqlite`,
  ),
);
// Invalid connection settings must not prevent access to local drafts.
const providerRegistry = createProviderRegistryFromEnv(process.env, {
  preferredProvider: store.readProviderPreference(),
  onConfigError: (error) => {
    console.error(error.message);
  },
});
const app = createApp(store, providerRegistry, {
  instanceId: applicationIdentity(root),
  version: JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version,
  shutdownToken: process.env.WORKLOG_LAUNCHER_TOKEN,
  shutdown: () => { void shutdown(); },
});
const server = createHttpServer(app);
let vite: ViteDevServer | undefined;
if (process.argv.includes("--dev")) {
  const { createServer } = await import("vite");
  vite = await createServer({
    server: { middlewareMode: true, ws: { server } },
    appType: "spa",
  });
  app.use(vite.middlewares);
} else {
  app.use(express.static(join(root, "dist")));
  app.get("/", (_req, res) => res.sendFile(join(root, "dist", "index.html")));
}
app.use(handleErrors);
app.use((_req, res) => res.sendStatus(404));
server.listen(port, "127.0.0.1", () => {
  console.log(`Worklog: http://127.0.0.1:${port}`);
});
async function shutdown() {
  await vite?.close();
  server.close(() => {
    store.close();
    process.exit(0);
  });
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
