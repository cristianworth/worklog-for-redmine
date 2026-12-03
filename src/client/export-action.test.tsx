import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { createDemoDataAccess } from "./demo-data-access";
import { WorklogDataProvider } from "./WorklogDataProvider";
import { App } from "./App";

afterEach(() => vi.unstubAllGlobals());

it("offers an explicit local export action in the period panel", () => {
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} });
  const html = renderToStaticMarkup(
    <WorklogDataProvider value={createDemoDataAccess({ today: "2026-11-13" })}>
      <App />
    </WorklogDataProvider>,
  );
  expect(html).toContain("Exportar CSV");
  expect(html).toContain("Edições não salvas ficam de fora");
  // Nothing is exported until the user clicks: the action starts disabled while loading.
  expect(html).toMatch(/<button[^>]*export-button[^>]*disabled/);
});
