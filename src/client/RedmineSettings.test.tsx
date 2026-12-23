import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDemoDataAccess } from "./demo-data-access";
import { createHttpDataAccess } from "./http-data-access";
import { RedmineSettings } from "./RedmineSettings";
import { WorklogDataProvider } from "./WorklogDataProvider";
import type { ConnectionStatus } from "./data-access";

afterEach(() => vi.unstubAllGlobals());

function renderSettings(
  mode: "local" | "demo",
  initialStatus: ConnectionStatus | null,
  extraProps: {
    switchBlockedReason?: string | null;
    hasUnsavedCatalog?: boolean;
  } = {},
) {
  const access = mode === "demo" ? createDemoDataAccess() : createHttpDataAccess();
  return renderToStaticMarkup(
    <WorklogDataProvider value={access}>
      <RedmineSettings
        onClose={() => {}}
        initialStatus={initialStatus}
        {...extraProps}
      />
    </WorklogDataProvider>,
  );
}

const localStatusWithProviders: ConnectionStatus = {
  configured: true,
  hasApiKey: true,
  certificateException: false,
  provider: "redmine",
  providerLabel: "Redmine",
  capabilities: { remoteDeletion: true },
  availableProviders: [
    {
      id: "redmine",
      label: "Redmine",
      configured: true,
      hasApiKey: true,
      certificateException: false,
      capabilities: { remoteDeletion: true },
    },
    {
      id: "businessmap",
      label: "Businessmap",
      configured: false,
      hasApiKey: false,
      certificateException: false,
      capabilities: { remoteDeletion: false },
    },
  ],
};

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

  it("renders provider selector in local mode with incomplete .env indicator and no secrets", () => {
    const html = renderSettings("local", localStatusWithProviders);
    expect(html).toContain("Provedor ativo");
    expect(html).toContain('role="radiogroup"');
    expect(html).toContain("Redmine");
    expect(html).toContain("Configurado no .env");
    expect(html).toContain("Businessmap");
    expect(html).toContain("Configuração incompleta no .env");
    const selectorHtml =
      html.match(/<fieldset class="provider-selector">[\s\S]*?<\/fieldset>/)?.[0] ?? "";
    expect(selectorHtml).not.toContain("https://");
    expect(selectorHtml).not.toContain("http://");
    expect(selectorHtml).not.toContain("REDMINE_API_KEY");
    expect(selectorHtml).not.toContain("BUSINESSMAP_API_KEY");
  });

  it("blocks provider switching with clear explanation when review, submission or unsaved catalog is active", () => {
    const blockedByReview = renderSettings("local", localStatusWithProviders, {
      switchBlockedReason: "Feche a revisão aberta antes de trocar de provedor.",
    });
    expect(blockedByReview).toContain("Feche a revisão aberta antes de trocar de provedor.");
    expect(blockedByReview).toMatch(/role="radio"[^>]*disabled=""/);

    const blockedByCatalog = renderSettings("local", localStatusWithProviders, {
      hasUnsavedCatalog: true,
    });
    expect(blockedByCatalog).toContain(
      "Salve ou descarte as alterações no catálogo de atividades antes de trocar de provedor.",
    );
    expect(blockedByCatalog).toMatch(/role="radio"[^>]*disabled=""/);
  });

  it("completely hides the provider selector in demo mode without HTTP calls", () => {
    const http = vi.fn(() => {
      throw new Error("HTTP must not be called in demo mode");
    });
    vi.stubGlobal("fetch", http);
    const demoHtml = renderSettings("demo", localStatusWithProviders);
    expect(demoHtml).toContain("Simulação isolada");
    expect(demoHtml).not.toContain("Provedor ativo");
    expect(demoHtml).not.toContain('role="radiogroup"');
    expect(demoHtml).not.toContain("Configuração incompleta no .env");
    expect(http).not.toHaveBeenCalled();
  });
});
