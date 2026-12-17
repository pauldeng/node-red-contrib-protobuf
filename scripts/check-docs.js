"use strict";

// Checks the Markdown documents: relative links and anchors, repository paths in code, and
// `npm run` names. Run with: npm run check:docs (npm run lint runs it too).
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const LOCAL = new Set(["node_modules", ".git", "coverage", "test-results", "playwright-report", "blob-report", ".codegraph"]);
// Paths in the documents that start with one of these folders must exist.
const FOLDERS = fs.readdirSync(ROOT, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && !LOCAL.has(entry.name))
  .map((entry) => entry.name);
const DOCS = [
  ...["README.md", "CHANGELOG.md", "AGENTS.md", "CLAUDE.md"],
  ...["docs", ".github"].flatMap((dir) => fs.readdirSync(path.join(ROOT, dir)).filter((name) => name.endsWith(".md")).map((name) => path.join(dir, name))),
];
const scripts = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).scripts;
const problems = [];

function slug(heading) {
  return heading.trim().toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, "").replace(/ /g, "-");
}

// The anchors of a file, as GitHub makes them (a repeated heading gets -1, -2, ...).
function anchors(file) {
  const seen = new Map();
  return new Set(withoutFences(fs.readFileSync(file, "utf8")).split("\n")
    .filter((line) => /^#{1,6} /.test(line))
    .map((line) => {
      const base = slug(line.replace(/^#+ /, "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1"));
      const count = seen.get(base) ?? 0;
      seen.set(base, count + 1);
      return count === 0 ? base : `${base}-${count}`;
    }));
}

function withoutFences(text) {
  return text.replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[ \t]*$/gm, (block) => block.replace(/[^\n]/g, ""));
}

// A path with * matches the folder listing. Other paths must exist.
function exists(target) {
  if (!target.includes("*")) {
    return fs.existsSync(path.join(ROOT, target));
  }
  const dir = path.dirname(target);
  const pattern = new RegExp(`^${path.basename(target).replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`);
  return fs.existsSync(path.join(ROOT, dir)) && fs.readdirSync(path.join(ROOT, dir)).some((name) => pattern.test(name));
}

function checkPath(doc, token, line) {
  const target = token.replace(/[.,:;)]+$/, "");
  if (target.includes("...") || target.includes("<") || exists(target)) {
    return true;
  }
  problems.push(`${doc}:${line}: path does not exist: ${target}`);
  return false;
}

function checkCode(doc, code, line) {
  for (const [, name] of code.matchAll(/npm run ([\w:.-]+)/g)) {
    if (!(name in scripts)) {
      problems.push(`${doc}:${line}: npm script does not exist: ${name}`);
    }
  }
  const tokens = code.trim().split(/\s+/).map((token) => token.replace(/^['"]|['"]$/g, ""));
  const isPath = (token) => FOLDERS.some((folder) => token.startsWith(`${folder}/`));
  const whole = code.trim();
  // A name with spaces, such as an example file, is checked as a whole first.
  if (isPath(whole) && exists(whole.replace(/[.,:;)]+$/, ""))) {
    return;
  }
  tokens.filter(isPath).forEach((token) => checkPath(doc, token, line));
}

for (const doc of DOCS) {
  const file = path.join(ROOT, doc);
  const text = fs.readFileSync(file, "utf8");
  const lines = text.split("\n");
  let fence = null;
  lines.forEach((content, index) => {
    const line = index + 1;
    const marker = /^(```|~~~)/.exec(content);
    if (marker) {
      fence = fence === null ? marker[1] : fence === marker[1] ? null : fence;
      return;
    }
    if (fence !== null) {
      checkCode(doc, content, line);
      return;
    }
    for (const [, code] of content.matchAll(/`([^`]+)`/g)) {
      checkCode(doc, code, line);
    }
    for (const [, target] of content.replace(/`[^`]*`/g, "").matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
      if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(target)) {
        continue;
      }
      const [location, anchor] = target.split("#");
      const linked = location === "" ? file : path.resolve(path.dirname(file), decodeURI(location.split("?")[0]));
      if (!fs.existsSync(linked)) {
        problems.push(`${doc}:${line}: link target does not exist: ${target}`);
      }
      else if (anchor && linked.endsWith(".md") && !anchors(linked).has(anchor)) {
        problems.push(`${doc}:${line}: anchor does not exist: ${target}`);
      }
    }
  });
}

if (problems.length > 0) {
  console.error(problems.join("\n"));
  process.exit(1);
}
console.log(`check-docs: ${DOCS.length} documents are consistent`);
