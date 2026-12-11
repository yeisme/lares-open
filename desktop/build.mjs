import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SUPPORTED_TARGETS = new Set([
  "darwin/arm64",
  "darwin/amd64",
  "linux/amd64",
  "linux/arm64",
  "windows/amd64",
]);

function hostTarget() {
  const os = process.platform === "win32" ? "windows" : process.platform === "darwin" ? "darwin" : "linux";
  const arch = process.arch === "arm64" ? "arm64" : process.arch === "x64" ? "amd64" : process.arch;
  return `${os}/${arch}`;
}

function readRootVersion(desktopDir) {
  const pkgPath = path.resolve(desktopDir, "../package.json");
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
  if (!pkg.version || typeof pkg.version !== "string") {
    throw new Error(`Missing version in ${pkgPath}`);
  }
  return pkg.version;
}

function parseArgs(argv, desktopDir) {
  let prepare = false;
  let bundle = false;
  let target = "";
  let version = "";

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--prepare") {
      prepare = true;
    } else if (arg === "--bundle") {
      bundle = true;
    } else if (arg.startsWith("--target=")) {
      target = arg.slice("--target=".length);
    } else if (arg === "--target") {
      target = argv[++i] ?? "";
    } else if (arg.startsWith("--version=")) {
      version = arg.slice("--version=".length);
    } else if (arg === "--version") {
      version = argv[++i] ?? "";
    } else {
      console.error(`Unknown argument: ${arg}`);
      process.exit(1);
    }
  }

  if (target !== "") {
    if (!SUPPORTED_TARGETS.has(target)) {
      console.error(
        `Unsupported --target "${target}". Supported targets: ${Array.from(SUPPORTED_TARGETS).join(", ")}`,
      );
      process.exit(1);
    }
  } else {
    target = hostTarget();
  }

  if (version === "") {
    version = readRootVersion(desktopDir);
  }
  if (!version) {
    console.error("Version must not be empty");
    process.exit(1);
  }

  const [targetOs, targetArch] = target.split("/");
  return { prepare, bundle, target, targetOs, targetArch, version };
}

function xmlEscape(value) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function buildInfoPlist(version) {
  const safeVersion = xmlEscape(version);
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key>
  <string>Lares</string>
  <key>CFBundleDisplayName</key>
  <string>Lares</string>
  <key>CFBundleIdentifier</key>
  <string>com.yeisme.personal-assistant</string>
  <key>CFBundleVersion</key>
  <string>${safeVersion}</string>
  <key>CFBundleShortVersionString</key>
  <string>${safeVersion}</string>
  <key>CFBundleExecutable</key>
  <string>lares-desktop</string>
  <key>CFBundleURLTypes</key>
  <array><dict><key>CFBundleURLSchemes</key><array><string>lares</string></array></dict></array>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>NSHighResolutionCapable</key>
  <true/>
</dict>
</plist>
`;
}

function buildDesktopEntry(version) {
  return `[Desktop Entry]
Type=Application
Name=Lares
Version=${version}
Exec=lares-desktop %u
MimeType=x-scheme-handler/lares;
Terminal=false
Categories=Utility;Development;
`;
}

const desktop = path.dirname(fileURLToPath(import.meta.url));
const opts = parseArgs(process.argv.slice(2), desktop);

const candidates = [path.resolve(desktop, "../apps/web/dist"), path.resolve(desktop, "../../../apps/web/dist")];
const dist = candidates.find((p) => existsSync(p));
const renderer = path.join(desktop, "renderer");
mkdirSync(renderer, { recursive: true });
// .gitkeep is the only tracked file in renderer/: it keeps `//go:embed all:renderer` compiling on a fresh clone. Everything else is a build artifact.
const KEEP = ".gitkeep";
for (const entry of readdirSync(renderer)) if (entry !== KEEP) rmSync(path.join(renderer, entry), { recursive: true, force: true });
if (dist) cpSync(dist, renderer, { recursive: true });
// The capsule is a tiny static companion page; it survives every renderer re-stage.
const capsuleSrc = path.join(desktop, "capsule");
for (const f of readdirSync(capsuleSrc)) {
  if (f.endsWith(".test.mjs")) continue;
  cpSync(path.join(capsuleSrc, f), path.join(renderer, f));
}
if (!existsSync(path.join(renderer, "index.html"))) {
  // Keep standalone builds useful when the frontend has not been built yet.
  writeFileSync(path.join(renderer, "index.html"), "<!doctype html><html><body><div id=app>Lares</div></body></html>\n");
}

const run = (command, args, env) => {
  const result = spawnSync(command, args, { cwd: desktop, env, stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
};

if (!opts.prepare) {
  let outFile;
  if (opts.bundle) {
    const bundleDir = path.join(desktop, "dist", `lares-desktop-${opts.targetOs}-${opts.targetArch}`);
    rmSync(bundleDir, { recursive: true, force: true });
    if (opts.targetOs === "darwin") {
      const contentsDir = path.join(bundleDir, "Lares.app", "Contents");
      const macosDir = path.join(contentsDir, "MacOS");
      mkdirSync(macosDir, { recursive: true });
      writeFileSync(path.join(contentsDir, "Info.plist"), buildInfoPlist(opts.version));
      outFile = path.join(macosDir, "lares-desktop");
    } else if (opts.targetOs === "linux") {
      mkdirSync(bundleDir, { recursive: true });
      writeFileSync(path.join(bundleDir, "lares.desktop"), buildDesktopEntry(opts.version));
      outFile = path.join(bundleDir, "lares-desktop");
    } else {
      mkdirSync(bundleDir, { recursive: true });
      outFile = path.join(bundleDir, "lares-desktop.exe");
    }
  } else {
    mkdirSync(path.join(desktop, "build"), { recursive: true });
    outFile = path.join("build", opts.targetOs === "windows" ? "pa-desktop.exe" : "pa-desktop");
  }

  const ldflags = `-s -w -X main.appVersion=${opts.version}`;
  const goEnv = {
    ...process.env,
    CGO_ENABLED: "0",
    GOOS: opts.targetOs,
    GOARCH: opts.targetArch,
  };
  run("go", ["build", "-trimpath", "-ldflags", ldflags, "-o", outFile, "."], goEnv);
}
