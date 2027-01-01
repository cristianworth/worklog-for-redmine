import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

describe("canonical time entry comparison lint", () => {
  it("keeps Redmine and Businessmap delegated to the shared canonical helper", () => {
    const script = fileURLToPath(
      new URL("../../scripts/check-canonical-comparison.mjs", import.meta.url),
    );
    const result = spawnSync(process.execPath, [script], {
      encoding: "utf8",
    });
    expect({
      status: result.status,
      stdout: result.stdout.trim(),
      stderr: result.stderr.trim(),
    }).toEqual({
      status: 0,
      stdout:
        "Canonical comparison lint passed: Redmine and Businessmap delegate matching and normalization to src/shared/submissions.ts.",
      stderr: "",
    });
  });
});
