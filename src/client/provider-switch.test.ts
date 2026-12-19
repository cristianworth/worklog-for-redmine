import { afterEach, describe, expect, it, vi } from "vitest";
import { createDemoDataAccess } from "./demo-data-access";
import { createHttpDataAccess } from "./http-data-access";
import {
  executeProviderSwitch,
  hasActiveSubmissionState,
  providerSwitchBlockReason,
} from "./provider-switch";
import type { SubmissionRecord } from "../shared/submissions";

afterEach(() => vi.unstubAllGlobals());

describe("provider switch guards and flow", () => {
  it("blocks switching when submission, review, saving or unsaved catalog is active", () => {
    expect(providerSwitchBlockReason({})).toBeNull();
    expect(providerSwitchBlockReason({ hasActiveSubmission: true })).toContain(
      "envio ou lote em andamento",
    );
    expect(providerSwitchBlockReason({ hasOpenReview: true })).toContain(
      "revisão aberta",
    );
    expect(providerSwitchBlockReason({ saving: true })).toContain(
      "gravação em andamento",
    );
    expect(providerSwitchBlockReason({ hasUnsavedCatalog: true })).toContain(
      "Salve ou descarte as alterações no catálogo",
    );

    const sendingReceipt = {
      state: "sending",
    } as unknown as SubmissionRecord;
    expect(
      hasActiveSubmissionState({ "2026-10-26:row-1": sendingReceipt }, []),
    ).toBe(true);
    expect(
      hasActiveSubmissionState({}, [
        { id: "b1", state: "running", items: [] } as never,
      ]),
    ).toBe(true);
    expect(
      hasActiveSubmissionState({}, [
        { id: "b2", state: "finished", items: [] } as never,
      ]),
    ).toBe(false);
  });

  it("switches provider via PUT /api/provider and reloads the new provider catalog", async () => {
    const request = vi.fn<typeof fetch>(async (url) => {
      if (url === "/api/provider") {
        return Response.json({
          configured: true,
          hasApiKey: true,
          certificateException: false,
          provider: "businessmap",
          providerLabel: "Businessmap",
          capabilities: { remoteDeletion: false },
          availableProviders: [],
        });
      }
      if (url === "/api/activities") {
        return Response.json({
          revision: 0,
          activities: [{ activityId: 401, name: "Desenvolvimento BM" }],
        });
      }
      throw new Error(`Unexpected URL: ${String(url)}`);
    });

    const data = createHttpDataAccess(request);
    const result = await executeProviderSwitch(data, "businessmap", {});
    expect(result.status.provider).toBe("businessmap");
    expect(result.status.providerLabel).toBe("Businessmap");
    expect(result.status.capabilities?.remoteDeletion).toBe(false);
    expect(result.catalog).toEqual({
      revision: 0,
      activities: [{ activityId: 401, name: "Desenvolvimento BM" }],
    });
    expect(request).toHaveBeenCalledTimes(2);
    expect(request).toHaveBeenNthCalledWith(1, "/api/provider", expect.objectContaining({ method: "PUT" }));
    expect(request).toHaveBeenNthCalledWith(2, "/api/activities", { signal: undefined });
  });

  it("does not call PUT /api/provider when blocked or in demo mode", async () => {
    const http = vi.fn<typeof fetch>(() => {
      throw new Error("HTTP must not be called");
    });
    const local = createHttpDataAccess(http);
    await expect(
      executeProviderSwitch(local, "businessmap", { hasOpenReview: true }),
    ).rejects.toThrow("revisão aberta");
    await expect(
      executeProviderSwitch(local, "businessmap", { hasUnsavedCatalog: true }),
    ).rejects.toThrow("Salve ou descarte");
    expect(http).not.toHaveBeenCalled();

    vi.stubGlobal("fetch", http);
    const demo = createDemoDataAccess({ today: "2026-10-26" });
    expect(demo.switchProvider).toBeUndefined();
    expect(await demo.readConnectionStatus()).toEqual({
      configured: false,
      hasApiKey: false,
      certificateException: false,
    });
    await expect(
      executeProviderSwitch(demo, "businessmap", {}),
    ).rejects.toThrow("apenas no modo local");
    expect(http).not.toHaveBeenCalled();
  });
});
