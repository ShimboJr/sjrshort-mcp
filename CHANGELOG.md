# Changelog

All notable changes to `@sjrshort/mcp` will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-12-13

### Added
- Initial release of `@sjrshort/mcp`, the official local stdio MCP server for SJr Short.
- Startup key verification against `GET /api/v1/me` with fast failure on `401`/`403` and zero secret logging.
- Read-only tools: `search_links`, `get_link`, `list_tags`, `list_domains`, `get_link_stats`, `get_workspace_overview`.
- Write tools: `create_short_link`, `update_link`, `create_qr_code`, `bulk_create_links` (max 25 items, `Idempotency-Key` support).
- Opt-in destructive tools (`SJR_MCP_ENABLE_DESTRUCTIVE=true`): `archive_link`, `delete_link`, requiring explicit `confirm: true` and a human-readable `summary`.
- Read-only mode (`SJR_MCP_READ_ONLY=true`) and dry-run preview mode (`--dry-run` / `SJR_MCP_DRY_RUN=true`).
- Prompt-injection framing (`<<<UNTRUSTED_DATA>>>`), control-character stripping, field truncation, and API key redaction across all outputs and logs.
- `User-Agent: sjrshort-mcp/0.1.0` and `X-SJR-Client: mcp/0.1.0` headers with retry/backoff on `429` (`Retry-After`) and safe requests only.

