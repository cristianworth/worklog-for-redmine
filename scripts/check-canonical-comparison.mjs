import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (relative) => readFileSync(join(root, relative), "utf8");
const shared = read("src/shared/submissions.ts");
const providers = {
  "src/server/redmine.ts": read("src/server/redmine.ts"),
  "src/server/businessmap.ts": read("src/server/businessmap.ts"),
};
const issues = [];
const requireMatch = (label, text, pattern, message) => {
  if (!pattern.test(text)) issues.push(`${label}: ${message}`);
};
const forbidMatch = (label, text, pattern, message) => {
  if (pattern.test(text)) issues.push(`${label}: ${message}`);
};
const importedFromShared = (text) => {
  const names = new Set();
  for (const match of text.matchAll(
    /import\s*\{([^}]*)\}\s*from\s*["']\.\.\/shared\/submissions["']/g,
  )) {
    for (const part of match[1].split(",")) {
      const name = part.trim().split(/\s+as\s+/)[0].trim();
      if (name) names.add(name);
    }
  }
  return names;
};

for (const name of [
  "canonicalTimeEntryMismatches",
  "timeEntryMismatches",
  "businessmapTimeEntryMismatches",
]) {
  requireMatch(
    "src/shared/submissions.ts",
    shared,
    new RegExp(`export function ${name}\\s*\\(`),
    `must export ${name} as the single source of comparison rules`,
  );
}
requireMatch(
  "src/shared/submissions.ts",
  shared,
  /function\s+matchesTimeEntry[\s\S]*?timeEntryMismatches\(entry,\s*snapshot\)\.length\s*===\s*0/,
  "matchesTimeEntry must derive from timeEntryMismatches",
);
const canonicalCalls = [
  ...shared.matchAll(/\bcanonicalTimeEntryMismatches\s*\(/g),
].length;
if (canonicalCalls < 3) {
  issues.push(
    "src/shared/submissions.ts: both provider adapters must delegate to canonicalTimeEntryMismatches",
  );
}

for (const [label, text] of Object.entries(providers)) {
  forbidMatch(
    label,
    text,
    /function\s+normalizeComment\b/,
    "must not define local comment normalization",
  );
  forbidMatch(
    label,
    text,
    /\.replace\(\/\\s\+\/g/,
    "must not define local whitespace normalization",
  );
  forbidMatch(
    label,
    text,
    /\.(?:comment|comments)\s*[!=]==?\s*snapshot\.comment/,
    "must not compare raw comments outside the canonical helper",
  );
  forbidMatch(
    label,
    text,
    /mismatches\.push\(/,
    "must not build local mismatch labels outside the canonical helper",
  );
  requireMatch(
    label,
    text,
    /const\s+mismatches\s*=\s*(?:businessmapTimeEntryMismatches|timeEntryMismatches)\(/,
    "inspectTimeEntry must derive mismatches from the shared canonical helper",
  );
  requireMatch(
    label,
    text,
    /\.\.\.\(mismatches\.length\s*\?\s*\{\s*mismatches\s*\}\s*:\s*\{\}\)/,
    "inspectTimeEntry must surface exact mismatch fields",
  );
}

const redmineImports = importedFromShared(providers["src/server/redmine.ts"]);
for (const required of ["matchesTimeEntry", "timeEntryMismatches"]) {
  if (!redmineImports.has(required))
    issues.push(
      `src/server/redmine.ts: must import ${required} from ../shared/submissions`,
    );
}
const businessmapImports = importedFromShared(
  providers["src/server/businessmap.ts"],
);
if (!businessmapImports.has("businessmapTimeEntryMismatches")) {
  issues.push(
    "src/server/businessmap.ts: must import businessmapTimeEntryMismatches from ../shared/submissions",
  );
}
requireMatch(
  "src/server/businessmap.ts",
  providers["src/server/businessmap.ts"],
  /function\s+matchesBusinessmapTimeEntry[\s\S]*?businessmapTimeEntryMismatches\(entry,\s*snapshot\)\.length\s*===\s*0/,
  "matchesBusinessmapTimeEntry must derive from businessmapTimeEntryMismatches",
);

if (issues.length) {
  console.error("Canonical comparison lint failed:");
  for (const issue of issues) console.error(`- ${issue}`);
  process.exit(1);
}
console.log(
  "Canonical comparison lint passed: Redmine and Businessmap delegate matching and normalization to src/shared/submissions.ts.",
);
