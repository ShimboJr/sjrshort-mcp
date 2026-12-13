import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  type DryRunRequestPreview,
  type PublicLink,
  type SjrApiClient,
  SjrApiError,
} from "./client.js";
import {
  buildSafeErrorResult,
  buildSafeToolResult,
  FIELD_LIMITS,
  type SafeToolResult,
  sanitizeTagList,
  sanitizeUntrustedString,
  sanitizeUntrustedStringOrNull,
} from "./safety.js";

export interface RegisterSjrToolsOptions {
  readOnly: boolean;
  enableDestructive: boolean;
  defaultDomain?: string;
}

export const READ_ONLY_TOOL_NAMES = [
  "search_links",
  "get_link",
  "list_tags",
  "list_domains",
  "get_link_stats",
  "get_workspace_overview",
] as const;

export const WRITE_TOOL_NAMES = [
  "create_short_link",
  "update_link",
  "create_qr_code",
  "bulk_create_links",
] as const;

export const DESTRUCTIVE_TOOL_NAMES = ["archive_link", "delete_link"] as const;

const RANGE_ENUM = z.enum(["24h", "7d", "30d", "90d"]);

function isDryRunPreview(value: unknown): value is DryRunRequestPreview {
  return (
    typeof value === "object" &&
    value !== null &&
    "dry_run" in value &&
    (value as { dry_run?: unknown }).dry_run === true
  );
}

function sanitizePublicLink(link: PublicLink, apiKey?: string) {
  return {
    id: link.id,
    code: sanitizeUntrustedString(link.code, FIELD_LIMITS.code, apiKey),
    domain: sanitizeUntrustedStringOrNull(
      link.domain ?? null,
      FIELD_LIMITS.domain,
      apiKey,
    ),
    short_url: sanitizeUntrustedString(link.short_url, FIELD_LIMITS.url, apiKey),
    long_url: sanitizeUntrustedString(link.long_url, FIELD_LIMITS.url, apiKey),
    title: sanitizeUntrustedStringOrNull(link.title, FIELD_LIMITS.title, apiKey),
    status: sanitizeUntrustedString(link.status, 32, apiKey),
    tags: sanitizeTagList(link.tags, apiKey),
    created_at: sanitizeUntrustedString(link.created_at, 64, apiKey),
    expires_at: sanitizeUntrustedStringOrNull(link.expires_at, 64, apiKey),
    click_count: Number.isFinite(link.click_count) ? link.click_count : 0,
  };
}

function sanitizeBreakdownList(
  raw: unknown,
  apiKey?: string,
  maxItems = 10,
): Array<{ name: string; clicks: number; share?: number }> {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, maxItems).map((item) => {
    const obj = (item && typeof item === "object"
      ? item
      : {}) as Record<string, unknown>;
    const rawName = obj.name ?? obj.label ?? obj.key ?? obj.value ?? "unknown";
    const clicks = Number(obj.clicks ?? obj.count ?? 0) || 0;
    const share =
      typeof obj.share === "number" && Number.isFinite(obj.share)
        ? obj.share
        : undefined;
    return {
      name: sanitizeUntrustedString(rawName, 120, apiKey),
      clicks,
      ...(share !== undefined ? { share } : {}),
    };
  });
}

function extractQrScans(stats: Record<string, unknown>): number | null {
  const summary = (
    stats.summary && typeof stats.summary === "object" ? stats.summary : stats
  ) as Record<string, unknown>;

  if (typeof summary.qrScans === "number") return summary.qrScans;
  if (typeof summary.qr_scans === "number") return summary.qr_scans;
  if (typeof stats.qrScans === "number") return stats.qrScans;
  if (typeof stats.qr_scans === "number") return stats.qr_scans;
  return null;
}

function formatError(err: unknown, apiKey?: string): SafeToolResult {
  if (err instanceof SjrApiError) {
    return buildSafeErrorResult(err.message, err.code, apiKey);
  }
  const msg = err instanceof Error ? err.message : "Unexpected tool error.";
  return buildSafeErrorResult(msg, "TOOL_ERROR", apiKey);
}

function formatDryRunResult(
  toolName: string,
  preview: DryRunRequestPreview,
  apiKey?: string,
): SafeToolResult {
  return buildSafeToolResult({
    summary: `[DRY RUN] ${toolName} would send ${preview.method} ${preview.url} (no request was sent).`,
    untrustedLabel: "dry_run_request",
    untrustedData: preview,
    structuredContent: {
      dry_run: true,
      tool: toolName,
      request: preview,
    },
    apiKey,
  });
}

/**
 * Registers SJr Short tools on an `McpServer` instance.
 *
 * Transport-agnostic: reused directly by the local stdio CLI today and by any
 * future remote Streamable-HTTP MCP server backed by OAuth tokens (see UPGRADE.md).
 */
export function registerSjrTools(
  server: McpServer,
  client: SjrApiClient,
  options: RegisterSjrToolsOptions,
): void {
  const apiKey = client.apiKey;

  // =========================================================================
  // READ-ONLY TOOLS (always registered)
  // =========================================================================

  server.registerTool(
    "search_links",
    {
      title: "Search Short Links",
      description:
        "Search or list short links in the active SJr Short workspace. Supports text query, tag filter (tag name or numeric tag ID), status filter, and cursor pagination (max 25 links per page). Never modifies data.",
      inputSchema: {
        query: z
          .string()
          .trim()
          .max(200)
          .optional()
          .describe("Search text matched against link title, code, or destination URL."),
        tag: z
          .string()
          .trim()
          .max(64)
          .optional()
          .describe("Filter by tag name (e.g. 'campaign') or numeric tag ID."),
        status: z
          .enum(["all", "active", "disabled", "blocked", "expired", "archived"])
          .optional()
          .describe("Filter links by status (default: all)."),
        limit: z
          .number()
          .int()
          .min(1)
          .max(25)
          .optional()
          .describe("Maximum number of links to return (1–25, default: 10)."),
        cursor: z
          .string()
          .trim()
          .max(256)
          .optional()
          .describe("Pagination cursor returned as next_cursor from a previous call."),
      },
      annotations: {
        title: "Search Short Links",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (args) => {
      try {
        let resolvedTagParam: string | undefined;
        if (args.tag) {
          if (/^\d+$/.test(args.tag)) {
            resolvedTagParam = args.tag;
          } else {
            // Resolve tag name -> numeric ID expected by GET /api/v1/links?tag=<id>
            const tags = await client.listTags();
            const match = tags.find(
              (t) => t.name.toLowerCase() === args.tag!.toLowerCase(),
            );
            if (!match) {
              return buildSafeToolResult({
                summary: `No tag named "${sanitizeUntrustedString(args.tag, 64, apiKey)}" exists in this workspace (0 links matched).`,
                structuredContent: {
                  links: [],
                  count: 0,
                  next_cursor: null,
                },
                apiKey,
              });
            }
            resolvedTagParam = String(match.id);
          }
        }

        const limit = Math.min(25, Math.max(1, args.limit ?? 10));
        const res = await client.listLinks({
          query: args.query,
          tag: resolvedTagParam,
          status: args.status,
          limit,
          cursor: args.cursor,
        });

        const safeLinks = res.data
          .slice(0, 25)
          .map((link) => sanitizePublicLink(link, apiKey));
        const nextCursor = res.next_cursor ?? null;

        return buildSafeToolResult({
          summary: `Found ${safeLinks.length} link(s)${nextCursor ? " (more pages available via next_cursor)" : ""}.`,
          untrustedLabel: "links",
          untrustedData: safeLinks,
          structuredContent: {
            links: safeLinks,
            count: safeLinks.length,
            next_cursor: nextCursor,
          },
          apiKey,
        });
      } catch (err) {
        return formatError(err, apiKey);
      }
    },
  );

  server.registerTool(
    "get_link",
    {
      title: "Get Short Link",
      description:
        "Retrieve full details for a single short link in the active workspace by its short code (e.g. 'abc1234') or numeric link ID. Never modifies data.",
      inputSchema: {
        code_or_id: z
          .string()
          .trim()
          .min(1)
          .max(64)
          .describe("Short link code (alias) or numeric link ID."),
      },
      annotations: {
        title: "Get Short Link",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async ({ code_or_id }) => {
      try {
        const link = await client.getLink(code_or_id);
        const safeLink = sanitizePublicLink(link, apiKey);
        return buildSafeToolResult({
          summary: `Retrieved link ${safeLink.code} (${safeLink.status}, ${safeLink.click_count} clicks).`,
          untrustedLabel: "link",
          untrustedData: safeLink,
          structuredContent: { link: safeLink },
          apiKey,
        });
      } catch (err) {
        return formatError(err, apiKey);
      }
    },
  );

  server.registerTool(
    "list_tags",
    {
      title: "List Workspace Tags",
      description:
        "List tags defined in the active SJr Short workspace along with their link counts. Use these tag names with search_links, create_short_link, or update_link. Never modifies data.",
      inputSchema: {},
      annotations: {
        title: "List Workspace Tags",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async () => {
      try {
        const rawTags = await client.listTags();
        const safeTags = rawTags.slice(0, 100).map((t) => ({
          id: t.id,
          name: sanitizeUntrustedString(t.name, FIELD_LIMITS.tag, apiKey),
          link_count: Number(t.linkCount ?? 0) || 0,
        }));
        return buildSafeToolResult({
          summary: `Workspace has ${safeTags.length} tag(s).`,
          untrustedLabel: "tags",
          untrustedData: safeTags,
          structuredContent: { tags: safeTags, count: safeTags.length },
          apiKey,
        });
      } catch (err) {
        return formatError(err, apiKey);
      }
    },
  );

  server.registerTool(
    "list_domains",
    {
      title: "List Branded Domains",
      description:
        "List custom branded domains configured in the active SJr Short workspace (read-only). Use an active domain's hostname as the 'domain' parameter when creating short links.",
      inputSchema: {
        active_only: z
          .boolean()
          .optional()
          .describe("When true, return only verified active domains ready for link creation."),
      },
      annotations: {
        title: "List Branded Domains",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async ({ active_only }) => {
      try {
        const res = await client.listDomains(Boolean(active_only));
        const safeDomains = res.domains.slice(0, 50).map((d) => ({
          id: d.id,
          hostname: sanitizeUntrustedString(
            d.hostname,
            FIELD_LIMITS.domain,
            apiKey,
          ),
          status: sanitizeUntrustedString(d.status ?? "active", 32, apiKey),
          is_default:
            d.isDefault === true ||
            (res.defaultDomainId !== null && d.id === res.defaultDomainId),
        }));
        return buildSafeToolResult({
          summary: `Found ${safeDomains.length} custom domain(s) in workspace.`,
          untrustedLabel: "domains",
          untrustedData: safeDomains,
          structuredContent: {
            domains: safeDomains,
            default_domain_id: res.defaultDomainId,
            count: safeDomains.length,
          },
          apiKey,
        });
      } catch (err) {
        return formatError(err, apiKey);
      }
    },
  );

  server.registerTool(
    "get_link_stats",
    {
      title: "Get Link Analytics",
      description:
        "Fetch click analytics for a single short link (total clicks, unique visitors, QR scans if tracked, top countries, referrers, and devices) over a selected time window. Requires stats:read scope.",
      inputSchema: {
        code_or_id: z
          .string()
          .trim()
          .min(1)
          .max(64)
          .describe("Short link code or numeric link ID."),
        range: RANGE_ENUM.optional().describe(
          "Analytics time window: 24h, 7d (default), 30d, or 90d.",
        ),
        include_bots: z
          .boolean()
          .optional()
          .describe("Whether to include known bot traffic (default: false)."),
      },
      annotations: {
        title: "Get Link Analytics",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async ({ code_or_id, range, include_bots }) => {
      try {
        const raw = await client.getLinkStats(code_or_id, {
          range: range ?? "7d",
          includeBots: Boolean(include_bots),
        });
        const summaryObj = (
          raw.summary && typeof raw.summary === "object" ? raw.summary : raw
        ) as Record<string, unknown>;
        const totalClicks =
          Number(summaryObj.totalClicks ?? summaryObj.clicks ?? 0) || 0;
        const uniqueVisitors =
          Number(
            summaryObj.uniqueVisitors ?? summaryObj.unique_visitors ?? 0,
          ) || 0;
        const qrScans = extractQrScans(raw);

        const breakdowns = (
          raw.breakdowns && typeof raw.breakdowns === "object"
            ? raw.breakdowns
            : raw
        ) as Record<string, unknown>;

        const statsPayload = {
          code_or_id: sanitizeUntrustedString(
            code_or_id,
            FIELD_LIMITS.code,
            apiKey,
          ),
          range: range ?? "7d",
          total_clicks: totalClicks,
          unique_visitors: uniqueVisitors,
          qr_scans: qrScans,
          top_countries: sanitizeBreakdownList(
            breakdowns.countries ?? breakdowns.topCountries,
            apiKey,
            10,
          ),
          top_referrers: sanitizeBreakdownList(
            breakdowns.referrers ?? breakdowns.topReferrers,
            apiKey,
            10,
          ),
          top_devices: sanitizeBreakdownList(
            breakdowns.devices ?? breakdowns.topDevices,
            apiKey,
            10,
          ),
          history_clamped: raw.historyClamped ?? null,
        };

        const qrNote =
          qrScans !== null ? `, ${qrScans} QR scans` : "";
        return buildSafeToolResult({
          summary: `Stats for ${statsPayload.code_or_id} (${statsPayload.range}): ${totalClicks} clicks, ${uniqueVisitors} unique visitors${qrNote}.`,
          untrustedLabel: "link_stats",
          untrustedData: statsPayload,
          structuredContent: { stats: statsPayload },
          apiKey,
        });
      } catch (err) {
        return formatError(err, apiKey);
      }
    },
  );

  server.registerTool(
    "get_workspace_overview",
    {
      title: "Get Workspace Overview",
      description:
        "Retrieve aggregated click analytics and identity overview for the active SJr Short workspace (workspace name, plan, total clicks, unique visitors, top links, and top countries). Requires stats:read scope.",
      inputSchema: {
        range: RANGE_ENUM.optional().describe(
          "Analytics time window: 24h, 7d (default), 30d, or 90d.",
        ),
      },
      annotations: {
        title: "Get Workspace Overview",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async ({ range }) => {
      try {
        const effectiveRange = range ?? "7d";
        const [me, rawOverview] = await Promise.all([
          client.getMe(),
          client.getWorkspaceOverview({ range: effectiveRange }),
        ]);

        const summaryObj = (
          rawOverview.summary && typeof rawOverview.summary === "object"
            ? rawOverview.summary
            : rawOverview
        ) as Record<string, unknown>;
        const totalClicks =
          Number(summaryObj.totalClicks ?? summaryObj.clicks ?? 0) || 0;
        const uniqueVisitors =
          Number(
            summaryObj.uniqueVisitors ?? summaryObj.unique_visitors ?? 0,
          ) || 0;

        const rawTopLinks = Array.isArray(rawOverview.topLinks)
          ? rawOverview.topLinks
          : [];
        const topLinks = rawTopLinks.slice(0, 10).map((item) => {
          const obj = (item && typeof item === "object"
            ? item
            : {}) as Record<string, unknown>;
          return {
            code: sanitizeUntrustedString(obj.code, FIELD_LIMITS.code, apiKey),
            title: sanitizeUntrustedStringOrNull(
              obj.title,
              FIELD_LIMITS.title,
              apiKey,
            ),
            clicks: Number(obj.clicks ?? 0) || 0,
          };
        });

        const breakdowns = (
          rawOverview.breakdowns && typeof rawOverview.breakdowns === "object"
            ? rawOverview.breakdowns
            : rawOverview
        ) as Record<string, unknown>;

        const overviewPayload = {
          workspace: {
            slug: sanitizeUntrustedString(me.workspace.slug, 64, apiKey),
            name: sanitizeUntrustedString(me.workspace.name, 100, apiKey),
            plan: sanitizeUntrustedString(me.plan, 32, apiKey),
            role: sanitizeUntrustedString(me.workspace.role, 32, apiKey),
          },
          range: effectiveRange,
          total_clicks: totalClicks,
          unique_visitors: uniqueVisitors,
          top_links: topLinks,
          top_countries: sanitizeBreakdownList(
            breakdowns.countries ?? breakdowns.topCountries,
            apiKey,
            10,
          ),
          history_clamped: rawOverview.historyClamped ?? null,
        };

        return buildSafeToolResult({
          summary: `Workspace "${overviewPayload.workspace.slug}" (${overviewPayload.workspace.plan}) over ${effectiveRange}: ${totalClicks} clicks, ${uniqueVisitors} unique visitors.`,
          untrustedLabel: "workspace_overview",
          untrustedData: overviewPayload,
          structuredContent: { overview: overviewPayload },
          apiKey,
        });
      } catch (err) {
        return formatError(err, apiKey);
      }
    },
  );

  // Stop here when read-only mode is enabled
  if (options.readOnly) {
    return;
  }

  // =========================================================================
  // WRITE TOOLS (omitted in SJR_MCP_READ_ONLY=true mode)
  // =========================================================================

  server.registerTool(
    "create_short_link",
    {
      title: "Create Short Link",
      description:
        "Shorten a destination URL in the active SJr Short workspace. Destination URLs are validated and safety-scanned by the server. Requires links:write scope. Sends an Idempotency-Key automatically.",
      inputSchema: {
        url: z
          .string()
          .trim()
          .url()
          .max(2048)
          .describe("Destination http:// or https:// URL to shorten."),
        alias: z
          .string()
          .trim()
          .regex(/^[A-Za-z0-9_-]{3,32}$/, "Alias must be 3–32 chars [A-Za-z0-9_-].")
          .optional()
          .describe("Optional custom back-half slug (3–32 characters)."),
        title: z
          .string()
          .trim()
          .max(200)
          .optional()
          .describe("Optional human-readable title for the link."),
        tags: z
          .array(z.string().trim().min(1).max(64))
          .max(20)
          .optional()
          .describe("Optional tag names to attach to the link."),
        domain: z
          .string()
          .trim()
          .max(253)
          .optional()
          .describe(
            "Optional active custom domain hostname (defaults to SJR_MCP_DEFAULT_DOMAIN or workspace default).",
          ),
        expires_at: z
          .string()
          .trim()
          .max(64)
          .optional()
          .describe("Optional ISO-8601 expiry timestamp (e.g. '2027-01-01T00:00:00Z')."),
      },
      annotations: {
        title: "Create Short Link",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async (args) => {
      try {
        const res = await client.createLink({
          url: args.url,
          ...(args.alias ? { alias: args.alias } : {}),
          ...(args.title ? { title: args.title } : {}),
          ...(args.tags ? { tags: args.tags } : {}),
          ...(args.domain ?? options.defaultDomain
            ? { domain: args.domain ?? options.defaultDomain }
            : {}),
          ...(args.expires_at ? { expires_at: args.expires_at } : {}),
        });

        if (isDryRunPreview(res)) {
          return formatDryRunResult("create_short_link", res, apiKey);
        }

        const safeLink = sanitizePublicLink(res, apiKey);
        return buildSafeToolResult({
          summary: `Created short link ${safeLink.short_url} (code: ${safeLink.code}).`,
          untrustedLabel: "created_link",
          untrustedData: safeLink,
          structuredContent: { link: safeLink },
          apiKey,
        });
      } catch (err) {
        return formatError(err, apiKey);
      }
    },
  );

  server.registerTool(
    "update_link",
    {
      title: "Update Short Link",
      description:
        "Update an existing short link's title, tags, destination URL, or active/disabled status. For archiving or deleting links, use the dedicated destructive tools when enabled. Requires links:write scope.",
      inputSchema: {
        code_or_id: z
          .string()
          .trim()
          .min(1)
          .max(64)
          .describe("Short link code or numeric link ID to update."),
        title: z
          .string()
          .trim()
          .max(200)
          .nullable()
          .optional()
          .describe("New title (or null to clear)."),
        tags: z
          .array(z.string().trim().min(1).max(64))
          .max(20)
          .optional()
          .describe("Replacement list of tag names."),
        destination_url: z
          .string()
          .trim()
          .url()
          .max(2048)
          .optional()
          .describe("New destination http:// or https:// URL (safety-scanned server-side)."),
        status: z
          .enum(["active", "disabled"])
          .optional()
          .describe("Set link status to 'active' or 'disabled'."),
      },
      annotations: {
        title: "Update Short Link",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (args) => {
      try {
        const body: {
          url?: string;
          title?: string | null;
          tags?: string[];
          status?: "active" | "disabled";
        } = {};
        if (args.title !== undefined) body.title = args.title;
        if (args.tags !== undefined) body.tags = args.tags;
        if (args.destination_url !== undefined) body.url = args.destination_url;
        if (args.status !== undefined) body.status = args.status;

        if (Object.keys(body).length === 0) {
          return buildSafeErrorResult(
            "Provide at least one field to update (title, tags, destination_url, or status).",
            "INVALID_INPUT",
            apiKey,
          );
        }

        const res = await client.updateLink(args.code_or_id, body);
        if (isDryRunPreview(res)) {
          return formatDryRunResult("update_link", res, apiKey);
        }

        const safeLink = sanitizePublicLink(res, apiKey);
        return buildSafeToolResult({
          summary: `Updated short link ${safeLink.code} (status: ${safeLink.status}).`,
          untrustedLabel: "updated_link",
          untrustedData: safeLink,
          structuredContent: { link: safeLink },
          apiKey,
        });
      } catch (err) {
        return formatError(err, apiKey);
      }
    },
  );

  server.registerTool(
    "create_qr_code",
    {
      title: "Create QR Code for Short Link",
      description:
        "Return a SJr Short QR code studio URL and the encoded short URL for an existing short link (pass code_or_id) or by creating a new short link first (pass url). Requires links:write when creating a new link, or links:read for an existing link.",
      inputSchema: {
        code_or_id: z
          .string()
          .trim()
          .min(1)
          .max(64)
          .optional()
          .describe("Existing short link code or ID to generate a QR link for."),
        url: z
          .string()
          .trim()
          .url()
          .max(2048)
          .optional()
          .describe("Destination URL to shorten first before returning its QR code URL."),
        alias: z
          .string()
          .trim()
          .regex(/^[A-Za-z0-9_-]{3,32}$/)
          .optional()
          .describe("Optional custom alias (only used when url is provided)."),
        title: z
          .string()
          .trim()
          .max(200)
          .optional()
          .describe("Optional title (only used when url is provided)."),
        tags: z
          .array(z.string().trim().min(1).max(64))
          .max(20)
          .optional()
          .describe("Optional tags (only used when url is provided)."),
        domain: z
          .string()
          .trim()
          .max(253)
          .optional()
          .describe("Optional custom domain (only used when url is provided)."),
        expires_at: z
          .string()
          .trim()
          .max(64)
          .optional()
          .describe("Optional ISO-8601 expiry timestamp (only used when url is provided)."),
      },
      annotations: {
        title: "Create QR Code for Short Link",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async (args) => {
      try {
        if (!args.code_or_id && !args.url) {
          return buildSafeErrorResult(
            "Provide either code_or_id (for an existing short link) or url (to create a new short link and QR code).",
            "INVALID_INPUT",
            apiKey,
          );
        }

        let link: PublicLink;
        if (args.code_or_id) {
          link = await client.getLink(args.code_or_id);
        } else {
          const created = await client.createLink({
            url: args.url!,
            ...(args.alias ? { alias: args.alias } : {}),
            ...(args.title ? { title: args.title } : {}),
            ...(args.tags ? { tags: args.tags } : {}),
            ...(args.domain ?? options.defaultDomain
              ? { domain: args.domain ?? options.defaultDomain }
              : {}),
            ...(args.expires_at ? { expires_at: args.expires_at } : {}),
          });
          if (isDryRunPreview(created)) {
            return formatDryRunResult("create_qr_code", created, apiKey);
          }
          link = created;
        }

        const safeLink = sanitizePublicLink(link, apiKey);
        const qrImageUrl = `${client.baseUrl}/dashboard/qr?code=${encodeURIComponent(safeLink.code)}`;
        const previewUrl = `${client.baseUrl}/${encodeURIComponent(safeLink.code)}+`;

        const payload = {
          code: safeLink.code,
          encoded_short_url: safeLink.short_url,
          qr_image_url: qrImageUrl,
          preview_url: previewUrl,
          title: safeLink.title,
          long_url: safeLink.long_url,
        };

        return buildSafeToolResult({
          summary: `QR code ready for ${safeLink.short_url}. Open ${qrImageUrl} to customize and download PNG/SVG.`,
          untrustedLabel: "qr_code",
          untrustedData: payload,
          structuredContent: payload,
          apiKey,
        });
      } catch (err) {
        return formatError(err, apiKey);
      }
    },
  );

  server.registerTool(
    "bulk_create_links",
    {
      title: "Bulk Create Short Links",
      description:
        "Create up to 25 short links in a single request and receive a partial-success report listing created links and any per-item errors. Sends an Idempotency-Key automatically. Requires links:write scope.",
      inputSchema: {
        items: z
          .array(
            z.object({
              url: z.string().trim().url().max(2048),
              alias: z
                .string()
                .trim()
                .regex(/^[A-Za-z0-9_-]{3,32}$/)
                .optional(),
              title: z.string().trim().max(200).optional(),
              tags: z.array(z.string().trim().min(1).max(64)).max(20).optional(),
              domain: z.string().trim().max(253).optional(),
              expires_at: z.string().trim().max(64).optional(),
            }),
          )
          .min(1)
          .max(25)
          .describe("List of 1 to 25 links to create."),
      },
      annotations: {
        title: "Bulk Create Short Links",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async ({ items }) => {
      try {
        const normalized = items.map((item) => ({
          url: item.url,
          ...(item.alias ? { alias: item.alias } : {}),
          ...(item.title ? { title: item.title } : {}),
          ...(item.tags ? { tags: item.tags } : {}),
          ...(item.domain ?? options.defaultDomain
            ? { domain: item.domain ?? options.defaultDomain }
            : {}),
          ...(item.expires_at ? { expires_at: item.expires_at } : {}),
        }));

        const res = await client.bulkCreateLinks(normalized);
        if (isDryRunPreview(res)) {
          return formatDryRunResult("bulk_create_links", res, apiKey);
        }

        const safeCreated = res.data.slice(0, 25).map((entry) => ({
          index: entry.index,
          link: sanitizePublicLink(entry.link, apiKey),
        }));
        const safeErrors = res.errors.slice(0, 25).map((e) => ({
          index: e.index,
          url: sanitizeUntrustedString(e.url, FIELD_LIMITS.url, apiKey),
          code: sanitizeUntrustedString(e.code, 64, apiKey),
          message: sanitizeUntrustedString(e.message, 200, apiKey),
        }));

        const payload = {
          summary: res.summary,
          created: safeCreated,
          errors: safeErrors,
        };

        return buildSafeToolResult({
          summary: `Bulk create finished: ${res.summary.succeeded}/${res.summary.total} succeeded, ${res.summary.failed} failed.`,
          untrustedLabel: "bulk_create_result",
          untrustedData: payload,
          structuredContent: payload,
          apiKey,
        });
      } catch (err) {
        return formatError(err, apiKey);
      }
    },
  );

  // =========================================================================
  // DESTRUCTIVE TOOLS (registered ONLY when SJR_MCP_ENABLE_DESTRUCTIVE=true)
  // =========================================================================

  if (!options.enableDestructive) {
    return;
  }

  server.registerTool(
    "archive_link",
    {
      title: "Archive Short Link (Destructive)",
      description:
        "Archive an existing short link (stops redirects until restored). Destructive opt-in tool: requires confirm=true AND a short human-readable summary of what will happen.",
      inputSchema: {
        code_or_id: z
          .string()
          .trim()
          .min(1)
          .max(64)
          .describe("Short link code or numeric link ID to archive."),
        confirm: z
          .boolean()
          .describe("Must be explicitly set to true to execute archiving."),
        summary: z
          .string()
          .trim()
          .min(5)
          .max(200)
          .describe("Short human-readable summary of the link being archived and why."),
      },
      annotations: {
        title: "Archive Short Link",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async ({ code_or_id, confirm, summary }) => {
      if (confirm !== true) {
        return buildSafeErrorResult(
          `Refused to archive link "${sanitizeUntrustedString(code_or_id, 64, apiKey)}": destructive actions require confirm: true along with a human-readable summary.`,
          "CONFIRMATION_REQUIRED",
          apiKey,
        );
      }

      try {
        const res = await client.updateLink(code_or_id, { status: "archived" });
        if (isDryRunPreview(res)) {
          return formatDryRunResult("archive_link", res, apiKey);
        }

        const safeLink = sanitizePublicLink(res, apiKey);
        return buildSafeToolResult({
          summary: `Archived link ${safeLink.code}. Summary: ${sanitizeUntrustedString(summary, 200, apiKey)}`,
          untrustedLabel: "archived_link",
          untrustedData: safeLink,
          structuredContent: { archived: true, link: safeLink },
          apiKey,
        });
      } catch (err) {
        return formatError(err, apiKey);
      }
    },
  );

  server.registerTool(
    "delete_link",
    {
      title: "Delete Short Link Permanently (Destructive)",
      description:
        "Permanently delete a short link from the workspace and purge its redirect cache immediately. This cannot be undone. Destructive opt-in tool: requires confirm=true AND a short human-readable summary.",
      inputSchema: {
        code_or_id: z
          .string()
          .trim()
          .min(1)
          .max(64)
          .describe("Short link code or numeric link ID to permanently delete."),
        confirm: z
          .boolean()
          .describe("Must be explicitly set to true to permanently delete the link."),
        summary: z
          .string()
          .trim()
          .min(5)
          .max(200)
          .describe("Short human-readable summary confirming permanent deletion."),
      },
      annotations: {
        title: "Delete Short Link Permanently",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async ({ code_or_id, confirm, summary }) => {
      if (confirm !== true) {
        return buildSafeErrorResult(
          `Refused to delete link "${sanitizeUntrustedString(code_or_id, 64, apiKey)}": permanent deletion requires confirm: true along with a human-readable summary.`,
          "CONFIRMATION_REQUIRED",
          apiKey,
        );
      }

      try {
        const res = await client.deleteLink(code_or_id);
        if (isDryRunPreview(res)) {
          return formatDryRunResult("delete_link", res, apiKey);
        }

        const safeCode = sanitizeUntrustedString(res.code, FIELD_LIMITS.code, apiKey);
        return buildSafeToolResult({
          summary: `Permanently deleted link ${safeCode}. Summary: ${sanitizeUntrustedString(summary, 200, apiKey)}`,
          untrustedLabel: "deleted_link",
          untrustedData: { deleted: Boolean(res.deleted), code: safeCode },
          structuredContent: { deleted: Boolean(res.deleted), code: safeCode },
          apiKey,
        });
      } catch (err) {
        return formatError(err, apiKey);
      }
    },
  );
}

