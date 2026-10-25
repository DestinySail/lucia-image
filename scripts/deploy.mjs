#!/usr/bin/env node
/**
 * Deploy to Cloudflare Pages without hard-coding the project name.
 *
 * Resolution order for the Pages project:
 *   1. CF_PAGES_PROJECT environment variable
 *   2. `name` field of the local (git-ignored) wrangler.toml
 *   3. "lucia-image"
 *
 * Runs the repo-local wrangler through the current Node binary so it behaves the
 * same on Windows (no .cmd shim) and inherits stdio (no piped capture).
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PRODUCTION_BRANCH = "main";

function projectName() {
  const fromEnv = process.env.CF_PAGES_PROJECT?.trim();
  if (fromEnv) return { name: fromEnv, source: "CF_PAGES_PROJECT" };

  for (const file of ["wrangler.toml", "wrangler.toml.example"]) {
    const path = resolve(root, file);
    if (!existsSync(path)) continue;
    const match = readFileSync(path, "utf8").match(/^\s*name\s*=\s*"([^"]+)"/m);
    if (!match) continue;
    // The example file ships a placeholder that is not a real project.
    if (file === "wrangler.toml.example") {
      return { name: match[1], source: `${file} (placeholder — set CF_PAGES_PROJECT to override)` };
    }
    return { name: match[1], source: file };
  }

  return { name: "lucia-image", source: "default" };
}

const wranglerBin = resolve(root, "node_modules/wrangler/bin/wrangler.js");
if (!existsSync(wranglerBin)) {
  console.error("[deploy] wrangler is not installed. Run `pnpm install` first.");
  process.exit(1);
}

const dist = resolve(root, "dist");
if (!existsSync(dist)) {
  console.error("[deploy] dist/ is missing. Run `pnpm build` first.");
  process.exit(1);
}

const { name, source } = projectName();
console.log(`[deploy] project="${name}" (from ${source}), branch=${PRODUCTION_BRANCH}`);

const child = spawn(
  process.execPath,
  [wranglerBin, "pages", "deploy", "dist", "--project-name", name, "--branch", PRODUCTION_BRANCH],
  { cwd: root, stdio: "inherit" },
);

child.on("exit", (code) => process.exit(code ?? 1));
child.on("error", (error) => {
  console.error(`[deploy] failed to start wrangler: ${error.message}`);
  process.exit(1);
});
