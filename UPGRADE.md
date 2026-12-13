# Upgrade Path: Remote Streamable-HTTP MCP Server (P26 OAuth)

`@sjrshort/mcp` is deliberately structured in **layers** so a future remote **Streamable-HTTP MCP server** (hosted on `sjrshort.com` or a dedicated MCP host) can reuse 100% of the tool definitions, Zod schemas, error mapping, and prompt-injection safety wrappers without rewriting business logic.

---

## Current Architecture (Local stdio + API Key)

```text
packages/mcp/src/
  config.ts   -> Parses env vars & CLI flags (stdio-specific)
  cli.ts      -> Validates key via GET /api/v1/me, connects StdioServerTransport (stdio-specific)
  ---------------------------------------------------------------------------
  client.ts   -> SjrApiClient interface + HttpSjrApiClient (reusable / swappable)
  safety.ts   -> Untrusted data delimiting, truncation, control-char strip, secret redaction (reusable)
  tools.ts    -> registerSjrTools(server, client, options) — all 12 tools + Zod + annotations (reusable)
  server.ts   -> createSjrMcpServer({ client, options }) — transport-agnostic McpServer factory (reusable)
```

Only `config.ts` and `cli.ts` know about `process.env`, `process.argv`, or `StdioServerTransport`. Everything below the line is **transport-agnostic and auth-agnostic**.

---

## How a Future Remote Streamable-HTTP Server Reuses This Layer

### 1. Swap Transport Only (`StreamableHTTPServerTransport`)
- Instead of `StdioServerTransport`, the remote endpoint constructs a `StreamableHTTPServerTransport` (stateless per-request mode, matching MCP `2025-11-25`+ guidance for serverless/horizontally scaled deployments) and connects it to the exact same `createSjrMcpServer({ client, options })` factory exported from `@sjrshort/mcp`.

### 2. Authenticate with P26 OAuth 2.1 Tokens Instead of `SJR_API_KEY`
- Implement a thin `OAuthSjrApiClient` (or instantiate `HttpSjrApiClient` with the verified per-request OAuth access token as its `Bearer` credential, or a direct in-process `ServiceSjrApiClient` implementing `SjrApiClient` that calls SJr Short's domain services with the OAuth actor).
- OAuth metadata (`/.well-known/oauth-protected-resource` + `/.well-known/oauth-authorization-server`), PKCE, and interactive consent screens from P26 bind each token to:
  - One **user** (`sub`),
  - One **workspace** (`workspace_id`),
  - Approved **scopes** (`links:read`, `links:write`, `stats:read`, and an explicit `links:destructive` scope before enabling `archive_link`/`delete_link`).
- Derive `RegisterSjrToolsOptions` dynamically per request from the token's granted scopes and workspace policy:
  - `readOnly: !token.scopes.includes("links:write")`
  - `enableDestructive: token.scopes.includes("links:destructive") && workspace.mcpAllowDestructive`

### 3. Consent, Per-Workspace Controls & Governance
- Add workspace settings (`mcp_enabled`, `mcp_read_only_enforced`, `mcp_allow_destructive`) managed by workspace owners/admins via `can(actor, workspace, "workspace.settings")`.
- Consent screen shows exact workspace name, client identity, requested scopes, and a warning before approving write or destructive scopes.
- Every remote MCP call enforces the same central `entitlements(workspace)` checks and rate limits.

### 4. Audit Logging & Telemetry
- Remote MCP calls send `X-SJR-Client: mcp-remote/<version>` (or set `auditVia: "mcp-remote"` with `oauthClientId` in `workspace_audit_log.meta`), extending the `via: "mcp"` trail already implemented in P27 without exposing tokens or secrets.
- Prompt-injection defenses in `safety.ts` (`<<<UNTRUSTED_DATA>>>`, truncation, control-char stripping, redaction) remain identical across both local stdio and remote Streamable-HTTP transports.

