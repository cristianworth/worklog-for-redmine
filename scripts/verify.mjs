import { spawnSync } from "node:child_process";

const isWindows = process.platform === "win32";

const steps = [
  ["test", ["test"]],
  ["check:comparison", ["run", "check:comparison"]],
  ["build", ["run", "build"]],
  ["build:demo", ["run", "build:demo"]],
  ["check:demo", ["run", "check:demo"]],
  ["build:pages", ["run", "build:pages"]],
  ["check:demo pages", ["run", "check:demo", "--", "/worklog-for-redmine/"]],
];

for (const [label, args] of steps) {
  console.log(`\n[verify] ${label}: npm ${args.join(" ")}`);
  const result = isWindows
    ? spawnSync(`npm ${args.join(" ")}`, { stdio: "inherit", shell: true })
    : spawnSync("npm", args, { stdio: "inherit" });
  if (result.error) {
    console.error(`[verify] ${label} failed to start: ${result.error.message}`);
    process.exit(1);
  }
  if (result.status !== 0) {
    console.error(`[verify] ${label} failed with exit code ${result.status ?? "unknown"}`);
    process.exit(result.status || 1);
  }
}

console.log("\n[verify] all checks passed");
