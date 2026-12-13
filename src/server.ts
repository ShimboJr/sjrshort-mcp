import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { SjrApiClient } from "./client.js";
import { type RegisterSjrToolsOptions, registerSjrTools } from "./tools.js";
import { PACKAGE_NAME, PACKAGE_VERSION } from "./version.js";

export interface CreateSjrMcpServerParams {
  client: SjrApiClient;
  options: RegisterSjrToolsOptions;
}

/**
 * Builds a configured `McpServer` instance wired to the SJr Short tool layer.
 * Kept independent of `StdioServerTransport` so both tests and a future remote
 * Streamable-HTTP MCP server can reuse it directly.
 */
export function createSjrMcpServer(params: CreateSjrMcpServerParams): McpServer {
  const server = new McpServer({
    name: PACKAGE_NAME,
    version: PACKAGE_VERSION,
  });

  registerSjrTools(server, params.client, params.options);
  return server;
}

