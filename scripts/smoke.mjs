/**
 * Smoke test for `@sjrshort/mcp` (built bundle or freshly installed via `npx`).
 *
 * Usage:
 *   node packages/mcp/scripts/smoke.mjs          # tests local dist/cli.js
 *   node packages/mcp/scripts/smoke.mjs --npx    # tests installed `npx -y @sjrshort/mcp`
 */

import { spawn } from "node:child_process";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI_PATH = path.resolve(__dirname, "..", "dist", "cli.js");
const useNpx = process.argv.includes("--npx");
const SMOKE_KEY = "sjr_live_00000000000000000000000000000002";

function runProcess(command, args, env) {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      env,
      shell: process.platform === "win32" && command === "npx",
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d.toString()));
    child.stderr.on("data", (d) => (stderr += d.toString()));
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

async function main() {
  const command = useNpx ? "npx" : process.execPath;
  const baseArgs = useNpx ? ["-y", "@sjrshort/mcp"] : [CLI_PATH];

  // 1. --version check
  const ver = await runProcess(command, [...baseArgs, "--version"], {
    PATH: process.env.PATH ?? "",
  });
  if (ver.code !== 0 || !ver.stderr.includes("@sjrshort/mcp")) {
    throw new Error(`--version smoke check failed: ${ver.stderr}`);
  }
  console.log(`[smoke] --version OK: ${ver.stderr.trim()}`);

  // 2. Missing SJR_API_KEY must fail fast
  const noKey = await runProcess(command, baseArgs, {
    PATH: process.env.PATH ?? "",
  });
  if (noKey.code === 0) {
    throw new Error("Expected non-zero exit when SJR_API_KEY is missing.");
  }
  console.log("[smoke] missing-key fail-fast OK");

  // 3. Full MCP stdio handshake + listTools + search_links against ephemeral mock server
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    res.writeHead(200, { "Content-Type": "application/json" });
    if (url.pathname === "/api/v1/me") {
      res.end(
        JSON.stringify({
          user: { id: "u-smoke", email: "smoke@example.com", name: "Smoke" },
          workspace: {
            id: "ws-smoke",
            slug: "smoke-ws",
            name: "Smoke Workspace",
            type: "personal",
            role: "owner",
            plan: "free",
            default_domain_id: null,
          },
          scopes: ["links:read", "stats:read"],
          plan: "free",
        }),
      );
      return;
    }
    if (url.pathname === "/api/v1/links") {
      res.end(
        JSON.stringify({
          data: [
            {
              id: 1,
              code: "smoke01",
              short_url: "https://sjrshort.com/smoke01",
              long_url: "https://example.com",
              title: "Smoke Link",
              status: "active",
              tags: [],
              created_at: new Date().toISOString(),
              expires_at: null,
              click_count: 3,
            },
          ],
          next_cursor: null,
        }),
      );
      return;
    }
    res.end(JSON.stringify({ items: [] }));
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  const mockUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const transport = new StdioClientTransport({
      command,
      args: baseArgs,
      env: {
        PATH: process.env.PATH ?? "",
        SJR_API_KEY: SMOKE_KEY,
        SJR_BASE_URL: mockUrl,
        SJR_MCP_READ_ONLY: "true",
      },
      stderr: "pipe",
    });

    const stderrChunks = [];
    transport.stderr?.on("data", (d) => stderrChunks.push(d.toString()));

    const client = new Client(
      { name: "sjrshort-mcp-smoke", version: "1.0.0" },
      { capabilities: {} },
    );
    await client.connect(transport);

    const tools = await client.listTools();
    if (tools.tools.length !== 6) {
      throw new Error(
        `Expected 6 read-only tools in smoke test, got ${tools.tools.length}`,
      );
    }

    const res = await client.callTool({
      name: "search_links",
      arguments: { limit: 5 },
    });
    if (res.isError) {
      throw new Error("search_links returned error in smoke test");
    }

    const stderrText = stderrChunks.join("");
    if (stderrText.includes(SMOKE_KEY)) {
      throw new Error("API key leaked into stderr!");
    }

    await client.close();
    console.log(
      `[smoke] stdio handshake + 6 read-only tools + search_links OK (${stderrText.trim()})`,
    );
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

main().catch((err) => {
  console.error("[smoke] FAILED:", err);
  process.exit(1);
});

