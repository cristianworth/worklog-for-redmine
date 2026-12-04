import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createDemoDataAccess } from "./demo-data-access";
import { createHttpDataAccess } from "./http-data-access";
import { RedmineSettings } from "./RedmineSettings";
import { WorklogDataProvider } from "./WorklogDataProvider";
import type { ConnectionStatus } from "./data-access";

function renderSettings(mode: "local" | "demo", initialStatus: ConnectionStatus | null) {
  const access = mode === "demo" ? createDemoDataAccess() : createHttpDataAccess();
  return renderToStaticMarkup(
    <WorklogDataProvider value={access}>
      <RedmineSettings onClose={() => {}} initialStatus={initialStatus} />
    </WorklogDataProvider>,
  );
}

describe("RedmineSettings multi-provider presentation", () => {
  it("shows Businessmap configuration and disabled remote-deletion notice", () => {
    const html = renderSettings("local", {
      configured: true,
      hasApiKey: true,
      certificateException: false,
      provider: "businessmap",
      providerLabel: "Businessmap",
      capabilities: { remoteDeletion: false },
    });
    expect(html).toContain("Acesso ao Businessmap");
    expect(html).toContain("WORKLOG_PROVIDER=businessmap");
    expect(html).toContain("BUSINESSMAP_URL");
    expect(html).toContain("BUSINESSMAP_API_KEY");
    expect(html).toContain(
      "A exclusão remota de lançamentos apropriados está desabilitada para Businessmap",
    );
  });

  it("preserves Redmine and isolated demo wording by default", () => {
    const redmineHtml = renderSettings("local", {
      configured: false,
      hasApiKey: false,
      certificateException: false,
      provider: "redmine",
      providerLabel: "Redmine",
      capabilities: { remoteDeletion: true },
    });
    expect(redmineHtml).toContain("Acesso ao Redmine");
    expect(redmineHtml).toContain("REDMINE_URL");
    expect(redmineHtml).toContain("REDMINE_API_KEY");
    expect(redmineHtml).not.toContain("exclusão remota de lançamentos apropriados está desabilitada");

    const demoHtml = renderSettings("demo", null);
    expect(demoHtml).toContain("Simulação isolada");
  });
});
