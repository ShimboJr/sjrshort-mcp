import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { HttpSjrApiClient, SjrApiError } from "./client.js";
import { ConfigError, loadMcpConfig } from "./config.js";
import { redactSecrets } from "./safety.js";
import { createSjrMcpServer } from "./server.js";
import { PACKAGE_NAME, PACKAGE_VERSION } from "./version.js";

function printHelp(): void {
  console.error(
    [
      `${PACKAGE_NAME} v${PACKAGE_VERSION} — Local stdio MCP server for SJr Short`,
      "",
      "Required environment variables:",
      "  SJR_API_KEY                 Scoped API key from SJr Short -> Dashboard -> Developers",
      "",
      "Optional environment variables:",
      "  SJR_BASE_URL                API origin (default: https://sjrshort.com; https required except localhost)",
      "  SJR_MCP_READ_ONLY           Set to 'true' to expose read-only tools only",
      "  SJR_MCP_ENABLE_DESTRUCTIVE  Set to 'true' to enable archive_link and delete_link",
      "  SJR_MCP_DEFAULT_DOMAIN      Optional default custom domain hostname for new links",
      "  SJR_MCP_DRY_RUN             Set to 'true' (or pass --dry-run) to preview write requests without sending",
      "",
      "Flags:",
      "  --dry-run                   Preview write/destructive API requests instead of sending them",
      "  --version, -v               Print version and exit",
      "  --help, -h                  Print this help text and exit",
    ].join("\n"),
  );
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  if (argv.includes("--version") || argv.includes("-v")) {
    console.error(`${PACKAGE_NAME} ${PACKAGE_VERSION}`);
    process.exit(0);
  }
  if (argv.includes("--help") || argv.includes("-h")) {
    printHelp();
    process.exit(0);
  }

  let apiKeyForRedaction: string | undefined = process.env.SJR_API_KEY;
  try {
    const config = loadMcpConfig(process.env, argv);
    apiKeyForRedaction = config.apiKey;

    const client = new HttpSjrApiClient({
      baseUrl: config.baseUrl,
      apiKey: config.apiKey,
      timeoutMs: config.timeoutMs,
      dryRun: config.dryRun,
    });

    // Fail fast on startup by validating the API key against GET /api/v1/me
    const me = await client.getMe();

    const mode = config.readOnly
      ? "read-only"
      : config.enableDestructive
        ? "destructive-enabled"
        : "standard";
    const scopesText =
      me.scopes && me.scopes.length > 0 ? me.scopes.join(",") : "none";

    // Log ONLY to stderr (stdout is strictly reserved for JSON-RPC MCP messages).
    // Never log or echo SJR_API_KEY.
    console.error(
      `[sjrshort-mcp] Connected (v${PACKAGE_VERSION}) | workspace=${me.workspace.slug} (${me.plan}) | scopes=${scopesText} | mode=${mode}${config.dryRun ? " | dry-run=true" : ""}`,
    );

    const server = createSjrMcpServer({
      client,
      options: {
        readOnly: config.readOnly,
        enableDestructive: config.enableDestructive,
        defaultDomain: config.defaultDomain,
      },
    });

    const transport = new StdioServerTransport();
    await server.connect(transport);
  } catch (err) {
    if (err instanceof ConfigError) {
      console.error(
        `[sjrshort-mcp] Configuration error: ${redactSecrets(err.message, apiKeyForRedaction)}`,
      );
      process.exit(1);
    }
    if (err instanceof SjrApiError) {
      console.error(
        `[sjrshort-mcp] Startup failed (${err.status} ${err.code}): ${redactSecrets(err.message, apiKeyForRedaction)}`,
      );
      process.exit(1);
    }
    const msg = err instanceof Error ? err.message : String(err);
    console.error(
      `[sjrshort-mcp] Fatal error: ${redactSecrets(msg, apiKeyForRedaction)}`,
    );
    process.exit(1);
  }
}

void main();

