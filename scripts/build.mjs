import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(__dirname, "..");
const distDir = path.join(pkgRoot, "dist");

fs.rmSync(distDir, { recursive: true, force: true });
fs.mkdirSync(distDir, { recursive: true });

const sharedConfig = {
  bundle: true,
  platform: "node",
  target: "node20",
  format: "esm",
  packages: "external",
  sourcemap: true,
  logLevel: "info",
};

// 1. Single executable CLI bundle (`npx @sjrshort/mcp` / `sjrshort-mcp`)
await esbuild.build({
  ...sharedConfig,
  entryPoints: [path.join(pkgRoot, "src", "cli.ts")],
  outfile: path.join(distDir, "cli.js"),
  banner: {
    js: "#!/usr/bin/env node",
  },
});

// 2. Reusable library bundle (for programmatic use & future Streamable-HTTP server)
await esbuild.build({
  ...sharedConfig,
  entryPoints: [path.join(pkgRoot, "src", "index.ts")],
  outfile: path.join(distDir, "index.js"),
});

try {
  fs.chmodSync(path.join(distDir, "cli.js"), 0o755);
} catch {
  // chmod is a no-op on Windows
}

