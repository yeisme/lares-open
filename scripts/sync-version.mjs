import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function jsonVersionTarget(relPath) {
  const absPath = path.join(ROOT, relPath);
  return {
    path: relPath,
    read() {
      const data = JSON.parse(readFileSync(absPath, "utf8"));
      return typeof data.version === "string" ? data.version : null;
    },
    write(nextVersion) {
      const raw = readFileSync(absPath, "utf8");
      const updated = raw.replace(
        /^(\s*"version"\s*:\s*)"([^"]+)"/m,
        (_, prefix) => `${prefix}"${nextVersion}"`,
      );
      if (updated === raw && this.read() !== nextVersion) {
        throw new Error(`Could not update version in ${relPath}`);
      }
      writeFileSync(absPath, updated);
    },
  };
}

function regexVersionTarget(relPath, pattern, formatReplacement, versionGroup = 2) {
  const absPath = path.join(ROOT, relPath);
  return {
    path: relPath,
    read() {
      const raw = readFileSync(absPath, "utf8");
      const match = raw.match(pattern);
      return match ? match[versionGroup] : null;
    },
    write(nextVersion) {
      const raw = readFileSync(absPath, "utf8");
      if (!pattern.test(raw)) {
        throw new Error(`Could not locate version pattern in ${relPath}`);
      }
      const updated = raw.replace(pattern, (...args) => formatReplacement(nextVersion, ...args));
      writeFileSync(absPath, updated);
    },
  };
}

const TARGETS = [
  jsonVersionTarget("package.json"),
  jsonVersionTarget("server/package.json"),
  regexVersionTarget(
    "desktop/mygo.config.ts",
    /^(\s*version:\s*)"([^"]+)"/m,
    (v, _m, prefix) => `${prefix}"${v}"`,
  ),
  regexVersionTarget(
    "desktop/main.go",
    /^(var\s+appVersion\s*=\s*)"([^"]+)"/m,
    (v, _m, prefix) => `${prefix}"${v}"`,
  ),
  regexVersionTarget(
    "node/Makefile",
    /^(VERSION\s*\?=\s*)(\S+)/m,
    (v, _m, prefix) => `${prefix}${v}`,
  ),
  regexVersionTarget(
    "node/build.sh",
    /^(VERSION="\$\{VERSION:-)([^}]+)(\}")/m,
    (v, _m, prefix, _cur, suffix) => `${prefix}${v}${suffix}`,
  ),
  regexVersionTarget(
    "node/cmd/lares-node/main.go",
    /^(var\s+version\s*=\s*)"([^"]+)"/m,
    (v, _m, prefix) => `${prefix}"${v}"`,
  ),
  regexVersionTarget(
    "packaging/homebrew/lares.rb",
    /^(\s*version\s+)"([^"]+)"/m,
    (v, _m, prefix) => `${prefix}"${v}"`,
  ),
];

function parseCliArgs(argv) {
  let mode = "check";
  let setVersion = "";

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--check") {
      mode = "check";
    } else if (arg === "--set") {
      mode = "set";
      setVersion = argv[++i] ?? "";
    } else if (arg.startsWith("--set=")) {
      mode = "set";
      setVersion = arg.slice("--set=".length);
    } else if (arg === "--help" || arg === "-h") {
      console.log("Usage: node scripts/sync-version.mjs [--check | --set <semver>]");
      process.exit(0);
    } else {
      console.error(`Unknown argument: ${arg}`);
      process.exit(2);
    }
  }

  return { mode, setVersion };
}

function printTable(rows) {
  const fileWidth = Math.max(4, ...rows.map((r) => r.path.length));
  const expWidth = Math.max(8, ...rows.map((r) => r.expected.length));
  const actWidth = Math.max(6, ...rows.map((r) => (r.actual ?? "<missing>").length));
  const pad = (s, n) => s.padEnd(n, " ");

  console.log(`${pad("FILE", fileWidth)}  ${pad("EXPECTED", expWidth)}  ${pad("ACTUAL", actWidth)}  STATUS`);
  console.log(`${"-".repeat(fileWidth)}  ${"-".repeat(expWidth)}  ${"-".repeat(actWidth)}  ------`);
  for (const row of rows) {
    const actual = row.actual ?? "<missing>";
    const status = row.actual === row.expected ? "OK" : "MISMATCH";
    console.log(`${pad(row.path, fileWidth)}  ${pad(row.expected, expWidth)}  ${pad(actual, actWidth)}  ${status}`);
  }
}

const { mode, setVersion } = parseCliArgs(process.argv.slice(2));

let canonical;
if (mode === "set") {
  if (!SEMVER_RE.test(setVersion)) {
    console.error(`Invalid semver "${setVersion}". Expected e.g. 0.1.0 or 0.1.0-rc.1`);
    process.exit(1);
  }
  canonical = setVersion;
  for (const target of TARGETS) {
    target.write(canonical);
  }
} else {
  canonical = TARGETS[0].read();
  if (!canonical || !SEMVER_RE.test(canonical)) {
    console.error(`Invalid canonical version in package.json: ${canonical}`);
    process.exit(1);
  }
}

const rows = TARGETS.map((target) => ({
  path: target.path,
  expected: canonical,
  actual: target.read(),
}));

printTable(rows);
const mismatches = rows.filter((row) => row.actual !== row.expected);
if (mismatches.length > 0) {
  process.exit(1);
}
