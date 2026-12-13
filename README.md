# @sjrshort/mcp

Official local **Model Context Protocol (MCP)** server (stdio transport) for **[SJr Short](https://sjrshort.com)**.

Connect Claude Desktop, Cursor, VS Code (GitHub Copilot), Claude Code, or any MCP-compatible host to your SJr Short workspace using a scoped REST API key. All calls go strictly through SJr Short's public `/api/v1/*` REST API — never the database or internal endpoints.

## Requirements

- **Node.js 20 LTS or newer**
- A scoped SJr Short API key created in **Dashboard → Developers** (use the **MCP assistant preset**)

## Quick Start

Run directly with `npx`:

```bash
SJR_API_KEY="sjr_live_YOUR_KEY" npx -y @sjrshort/mcp
```

Test write tools without modifying anything using `--dry-run`:

```bash
SJR_API_KEY="sjr_live_YOUR_KEY" npx -y @sjrshort/mcp --dry-run
```

## Configuration (Environment Variables)

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `SJR_API_KEY` | **Yes** | — | Scoped API key (`sjr_live_...`) bound to one workspace. |
| `SJR_BASE_URL` | No | `https://sjrshort.com` | API base URL. Must use `https://` (`http://` is allowed only for `localhost` / `127.0.0.1` development). |
| `SJR_MCP_READ_ONLY` | No | `false` | Set to `true` to hide all write and destructive tools. Recommended for search/analytics assistants. |
| `SJR_MCP_ENABLE_DESTRUCTIVE` | No | `false` | Set to `true` to expose `archive_link` and `delete_link` (ignored if `SJR_MCP_READ_ONLY=true`). |
| `SJR_MCP_DEFAULT_DOMAIN` | No | — | Optional default active custom domain hostname (e.g. `go.acme.com`) applied when creating links. |
| `SJR_MCP_DRY_RUN` | No | `false` | Set to `true` (or pass `--dry-run`) to return planned HTTP requests instead of sending writes. |
| `SJR_MCP_TIMEOUT_MS` | No | `15000` | Per-request HTTP timeout in milliseconds (`500`–`60000`). |

On startup, the server calls `GET /api/v1/me` to validate `SJR_API_KEY`, prints the connected workspace, plan, scopes, and mode to `stderr` (never printing the key), and exits non-zero immediately on `401` / `403`.

## Client Configuration

### Claude Desktop

Add to `~/Library/Application Support/Claude/claude_desktop_config.json` (macOS) or `%APPDATA%\Claude\claude_desktop_config.json` (Windows):

```json
{
  "mcpServers": {
    "sjrshort": {
      "command": "npx",
      "args": ["-y", "@sjrshort/mcp"],
      "env": {
        "SJR_API_KEY": "sjr_live_YOUR_DEDICATED_KEY",
        "SJR_BASE_URL": "https://sjrshort.com",
        "SJR_MCP_READ_ONLY": "true"
      }
    }
  }
}
```

### Cursor

Add to `~/.cursor/mcp.json` (or `.cursor/mcp.json` in your workspace):

```json
{
  "mcpServers": {
    "sjrshort": {
      "command": "npx",
      "args": ["-y", "@sjrshort/mcp"],
      "env": {
        "SJR_API_KEY": "sjr_live_YOUR_DEDICATED_KEY",
        "SJR_BASE_URL": "https://sjrshort.com"
      }
    }
  }
}
```

### VS Code (GitHub Copilot Agent Mode)

Add to `.vscode/mcp.json` (prompts for the API key securely instead of committing it to git):

```json
{
  "inputs": [
    {
      "type": "promptString",
      "id": "sjr-api-key",
      "description": "SJr Short scoped API key",
      "password": true
    }
  ],
  "servers": {
    "sjrshort": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@sjrshort/mcp"],
      "env": {
        "SJR_API_KEY": "${input:sjr-api-key}",
        "SJR_BASE_URL": "https://sjrshort.com",
        "SJR_MCP_READ_ONLY": "true"
      }
    }
  }
}
```

### Claude Code

```bash
claude mcp add sjrshort \
  -e SJR_API_KEY=sjr_live_YOUR_DEDICATED_KEY \
  -e SJR_BASE_URL=https://sjrshort.com \
  -e SJR_MCP_READ_ONLY=true \
  -- npx -y @sjrshort/mcp
```

## Available Tools

### Read-Only (always registered)
- `search_links` — search/filter links by query, tag name/ID, or status with cursor pagination (max 25/page).
- `get_link` — inspect a single link by code or numeric ID.
- `list_tags` — list workspace tags and link counts.
- `list_domains` — list workspace custom branded domains.
- `get_link_stats` — per-link clicks, unique visitors, QR scans (when available), countries, referrers, and devices.
- `get_workspace_overview` — workspace metadata, plan, aggregated clicks, unique visitors, and top links.

### Write (disabled when `SJR_MCP_READ_ONLY=true`)
- `create_short_link` — shorten a URL with optional alias, title, tags, domain, and expiry (sends `Idempotency-Key`).
- `update_link` — update title, tags, destination URL, or active/disabled status.
- `create_qr_code` — return the QR studio URL and encoded short URL for an existing or newly created link.
- `bulk_create_links` — create up to 25 short links with partial-success reporting (sends `Idempotency-Key`).

### Destructive (registered only when `SJR_MCP_ENABLE_DESTRUCTIVE=true` and not read-only)
- `archive_link` — archive a link; requires `confirm: true` and a human-readable `summary`.
- `delete_link` — permanently delete a link and purge edge cache; requires `confirm: true` and a human-readable `summary`.

**Never exposed:** billing, team members, API keys, custom domain management, webhooks, admin console, or account deletion.

## Testing with MCP Inspector & Real Clients

### 1. MCP Inspector (recommended before connecting a client)

From the monorepo root after building (`pnpm mcp:build`):

```bash
SJR_API_KEY="sjr_live_YOUR_KEY" \
SJR_BASE_URL="https://sjrshort.com" \
npx @modelcontextprotocol/inspector node packages/mcp/dist/cli.js --dry-run
```

1. Open the Inspector URL printed in your terminal.
2. Click **Connect** and confirm the startup stderr banner shows your workspace slug and scopes (never the API key).
3. Under **Tools**, verify `search_links`, `get_workspace_overview`, and `create_short_link` (in `--dry-run`, `create_short_link` previews the sanitized HTTP request without writing).

### 2. Local Client Verification (Claude Desktop / Cursor / VS Code)

1. Point the client config's `command` to `node` and `args` to the absolute path of `packages/mcp/dist/cli.js` (or use `npx -y @sjrshort/mcp` once published).
2. Ask the assistant: *"List my last 5 SJr Short links and show click stats for the top one."*
3. Verify the workspace audit log in SJr Short records `via: "mcp"` on any created/updated links.

## Security Notes

- **Dedicated key:** Generate a dedicated key via the **MCP assistant preset** in Dashboard → Developers and revoke it anytime with one click.
- **Prompt-injection defense:** All untrusted link fields (titles, tags, notes, destinations, domains) have control/bidi characters stripped, long strings truncated, and are framed inside `<<<UNTRUSTED_DATA>>> ... <<<END_UNTRUSTED_DATA>>>` blocks accompanied by an explicit non-instruction notice.
- **No secret leaks:** `SJR_API_KEY` is redacted from logs, dry-run previews, tool outputs, and error responses.
- **Auditability:** Requests send `User-Agent: sjrshort-mcp/<version>` and `X-SJR-Client: mcp/<version>`, recorded as `via: "mcp"` in workspace audit logs and API usage metrics.

