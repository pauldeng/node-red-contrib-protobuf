"use strict";

// Checks the file list of `npm pack --dry-run --json`: only the expected top-level entries,
// no protoc binary, no test file, no big file. Run with: npm run test:pack
const { execFileSync } = require("node:child_process");
const path = require("node:path");

const ALLOWED = /^(?:src\/|examples\/|README\.md$|CHANGELOG\.md$|LICENSE$|package\.json$)/;
const FORBIDDEN = /(?:^|\/)protoc(?:-[\w.-]+)?(?:\.exe)?$|\.(?:test|spec)\.[cm]?js$|(?:^|\/)tests?\//;
const MAX_BYTES = 512 * 1024;

const out = execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
  cwd: path.resolve(__dirname, ".."),
  encoding: "utf8",
  maxBuffer: 64 * 1024 * 1024,
});
const parsed = JSON.parse(out);
// npm 11 gives an array; npm 12 gives an object keyed by package name.
const manifest = Array.isArray(parsed) ? parsed[0] : Object.values(parsed)[0];

const problems = manifest.files.flatMap(({ path: file, size }) => {
  if (!ALLOWED.test(file)) return [`unexpected file: ${file}`];
  if (FORBIDDEN.test(file)) return [`forbidden file: ${file}`];
  if (size > MAX_BYTES) return [`file above ${MAX_BYTES} bytes: ${file} (${size})`];
  return [];
});
if (problems.length > 0) {
  console.error(problems.join("\n"));
  process.exit(1);
}
console.log(`Verified ${manifest.files.length} package files`);
