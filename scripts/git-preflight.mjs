#!/usr/bin/env node
import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const cwd = process.cwd();

function run(cmd) {
  try {
    return {
      ok: true,
      out: execSync(cmd, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim(),
    };
  } catch (err) {
    return {
      ok: false,
      out: String(err?.stdout || err?.stderr || err?.message || "").trim(),
    };
  }
}

console.log("=== Crackpilot Git Pre-Flight & Secret Safety Check ===");

const insideGit = run("git rev-parse --is-inside-work-tree");
if (!insideGit.ok || insideGit.out !== "true") {
  console.log("[WARN] Not a git repository yet. Run `git init` and add your remote before pushing.");
  console.log("[INFO] Checking critical project files on disk...");
} else {
  const branch = run("git branch --show-current").out || "(detached)";
  const status = run("git status --short --untracked-files=all").out;
  const remotes = run("git remote -v").out;

  console.log(`Branch: ${branch}`);
  console.log(`Remotes:\n${remotes || "  (none configured)"}`);

  if (status) {
    console.log(`\nChanged / Untracked Files:\n${status}`);
  } else {
    console.log("\nWorking tree is clean (0 missed/untracked files).");
  }

  const aheadBehind = run("git status -sb").out.split("\n")[0] || "";
  console.log(`Sync status: ${aheadBehind}`);

  // Verify no sensitive files are tracked in git
  const tracked = run("git ls-files").out.split(/\r?\n/).filter(Boolean);
  const forbiddenTracked = tracked.filter((f) =>
    /(^\.env$|\.env\.local$|server\/data\/.*\.json$|logs\/|\.pem$|\.key$)/i.test(f)
  );
  if (forbiddenTracked.length > 0) {
    console.error("\n[BLOCKED] Sensitive runtime/secret files tracked in git:");
    for (const f of forbiddenTracked) console.error(`  - ${f}`);
    process.exit(1);
  }
}

// Check required project files exist
const requiredFiles = [
  "package.json",
  "server.ts",
  "tsconfig.json",
  "vercel.json",
  ".gitignore",
  ".env.example",
  ".github/workflows/ci.yml",
  ".github/workflows/build-exe.yml",
];
const missing = requiredFiles.filter((f) => !fs.existsSync(path.join(cwd, f)));
if (missing.length > 0) {
  console.error("[FAIL] Missing required project files:", missing.join(", "));
  process.exit(1);
}

// Scan source files for accidentally hardcoded live API keys
const secretPatterns = [
  { label: "OpenAI key", re: /\bsk-[A-Za-z0-9]{24,}\b/ },
  { label: "Groq key", re: /\bgsk_[A-Za-z0-9]{20,}\b/ },
  { label: "Google/Gemini key", re: /\bAIza[0-9A-Za-z_-]{30,}\b/ },
  {
    label: "Private key block",
    re: /-----BEGIN (?:RSA |EC )?PRIVATE KEY-----\s*[A-Za-z0-9+/=\r\n]{40,}-----END (?:RSA |EC )?PRIVATE KEY-----/,
  },
];

const scanDirs = ["src", "server", "api", "electron", ".github"];
const findings = [];
function walk(dir) {
  const full = path.join(cwd, dir);
  if (!fs.existsSync(full)) return;
  for (const entry of fs.readdirSync(full, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "data") continue;
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(p);
    } else if (/\.(ts|tsx|js|cjs|mjs|yml|yaml|json)$/i.test(entry.name)) {
      const text = fs.readFileSync(path.join(cwd, p), "utf8");
      for (const pat of secretPatterns) {
        if (pat.re.test(text)) {
          findings.push(`${p}: possible ${pat.label}`);
        }
      }
    }
  }
}
for (const d of scanDirs) walk(d);

if (findings.length > 0) {
  console.error("\n[BLOCKED] Potential hardcoded secrets detected:");
  for (const f of findings) console.error(`  - ${f}`);
  process.exit(1);
}

console.log("\n[PASS] Git pre-flight & secret hygiene check passed.");
