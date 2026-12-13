import crypto from "node:crypto";
import { redactSecrets } from "./safety.js";
import { CLIENT_HEADER, USER_AGENT } from "./version.js";

export interface MeResponse {
  user: {
    id: string;
    email: string;
    name: string | null;
  };
  workspace: {
    id: string;
    slug: string;
    name: string;
    type: string;
    role: string;
    plan: string;
    default_domain_id: number | null;
  };
  scopes: string[];
  plan: string;
  auth_kind?: string;
  key_prefix?: string;
}

export interface PublicLink {
  id: number;
  code: string;
  domain?: string | null;
  short_url: string;
  long_url: string;
  title: string | null;
  status: string;
  tags: string[];
  created_at: string;
  expires_at: string | null;
  click_count: number;
}

export interface LinkListResponse {
  data: PublicLink[];
  next_cursor: string | null;
}

export interface TagItem {
  id: number;
  name: string;
  linkCount?: number;
  createdAt?: string;
}

export interface DomainItem {
  id: number;
  hostname: string;
  status?: string;
  isDefault?: boolean;
  rootRedirectUrl?: string | null;
  createdAt?: string;
}

export interface BulkCreateResponse {
  data: Array<{ index: number; link: PublicLink }>;
  errors: Array<{
    index: number;
    url: string;
    code: string;
    message: string;
  }>;
  summary: {
    total: number;
    succeeded: number;
    failed: number;
  };
}

export interface DeleteLinkResponse {
  deleted: boolean;
  code: string;
}

export interface DryRunRequestPreview {
  dry_run: true;
  method: "POST" | "PATCH" | "DELETE";
  url: string;
  headers: Record<string, string>;
  body?: unknown;
}

export class SjrApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryAfterSeconds?: number;

  constructor(params: {
    status: number;
    code: string;
    message: string;
    retryAfterSeconds?: number;
  }) {
    super(params.message);
    this.name = "SjrApiError";
    this.status = params.status;
    this.code = params.code;
    this.retryAfterSeconds = params.retryAfterSeconds;
  }
}

export interface SjrApiClient {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly dryRun: boolean;

  getMe(): Promise<MeResponse>;
  listLinks(params: {
    query?: string;
    tag?: string;
    status?: string;
    limit?: number;
    cursor?: string;
  }): Promise<LinkListResponse>;
  getLink(codeOrId: string): Promise<PublicLink>;
  listTags(): Promise<TagItem[]>;
  listDomains(activeOnly?: boolean): Promise<{
    domains: DomainItem[];
    defaultDomainId: number | null;
  }>;
  getLinkStats(
    codeOrId: string,
    params: { range?: string; includeBots?: boolean },
  ): Promise<Record<string, unknown>>;
  getWorkspaceOverview(params: {
    range?: string;
  }): Promise<Record<string, unknown>>;
  createLink(
    body: {
      url: string;
      alias?: string;
      title?: string;
      tags?: string[];
      domain?: string | null;
      expires_at?: string;
    },
    idempotencyKey?: string,
  ): Promise<PublicLink | DryRunRequestPreview>;
  updateLink(
    codeOrId: string,
    body: {
      url?: string;
      title?: string | null;
      tags?: string[];
      status?: "active" | "disabled" | "archived";
    },
  ): Promise<PublicLink | DryRunRequestPreview>;
  bulkCreateLinks(
    items: Array<{
      url: string;
      alias?: string;
      title?: string;
      tags?: string[];
      domain?: string | null;
      expires_at?: string;
    }>,
    idempotencyKey?: string,
  ): Promise<BulkCreateResponse | DryRunRequestPreview>;
  deleteLink(codeOrId: string): Promise<DeleteLinkResponse | DryRunRequestPreview>;
}

const MAX_RETRIES = 2;
const MAX_RETRY_AFTER_MS = 10_000;

function parseRetryAfterMs(headerVal: string | null): number | undefined {
  if (!headerVal) return undefined;
  const trimmed = headerVal.trim();
  const numeric = Number(trimmed);
  if (Number.isFinite(numeric) && numeric >= 0) {
    return Math.min(MAX_RETRY_AFTER_MS, Math.max(50, Math.round(numeric * 1000)));
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    const delta = dateMs - Date.now();
    if (delta > 0) return Math.min(MAX_RETRY_AFTER_MS, delta);
  }
  return undefined;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function mapHttpErrorToUserMessage(params: {
  status: number;
  apiCode?: string;
  apiMessage?: string;
  retryAfterSeconds?: number;
  apiKey?: string;
}): { code: string; message: string } {
  const rawCode = (params.apiCode ?? "").toUpperCase();
  const safeDetail = params.apiMessage
    ? redactSecrets(params.apiMessage, params.apiKey)
    : "";

  if (params.status === 401) {
    return {
      code: rawCode || "UNAUTHORIZED",
      message:
        "Authentication failed: SJR_API_KEY is invalid, expired, or revoked. Create a new key in SJr Short -> Dashboard -> Developers.",
    };
  }

  if (rawCode === "INSUFFICIENT_SCOPE") {
    return {
      code: "INSUFFICIENT_SCOPE",
      message:
        safeDetail ||
        "This API key lacks the required scope for this tool. Create a key with the necessary scope in Dashboard -> Developers.",
    };
  }

  if (params.status === 402 || rawCode === "UPGRADE_REQUIRED") {
    return {
      code: "PLAN_LIMIT_REACHED",
      message:
        safeDetail ||
        "Workspace plan limit reached. Upgrade your workspace plan in SJr Short -> Billing to continue.",
    };
  }

  if (params.status === 403) {
    return {
      code: rawCode || "FORBIDDEN",
      message:
        safeDetail ||
        "Access denied. Check your API key scopes and workspace permissions.",
    };
  }

  if (params.status === 404) {
    return {
      code: rawCode || "NOT_FOUND",
      message: safeDetail || "Requested resource was not found in this workspace.",
    };
  }

  if (params.status === 409) {
    return {
      code: rawCode || "CONFLICT",
      message:
        safeDetail || "Conflict: that custom alias is already in use.",
    };
  }

  if (rawCode === "UNSAFE_URL" || rawCode === "BLOCKED_DOMAIN") {
    return {
      code: rawCode,
      message:
        safeDetail ||
        "The destination URL was blocked by SJr Short safety scanning or domain policy.",
    };
  }

  if (params.status === 400 || params.status === 422) {
    return {
      code: rawCode || "VALIDATION_ERROR",
      message: safeDetail || "The request parameters were invalid.",
    };
  }

  if (params.status === 429) {
    const waitHint =
      params.retryAfterSeconds !== undefined
        ? ` Retry after ~${params.retryAfterSeconds}s.`
        : " Please wait a moment and try again.";
    return {
      code: "RATE_LIMITED",
      message: `SJr Short API rate limit exceeded.${waitHint}`,
    };
  }

  if (params.status >= 500) {
    return {
      code: rawCode || "SERVER_ERROR",
      message: `SJr Short API returned a temporary server error (HTTP ${params.status}). Please retry shortly.`,
    };
  }

  return {
    code: rawCode || `HTTP_${params.status}`,
    message: safeDetail || `Request failed with HTTP ${params.status}.`,
  };
}

export interface HttpSjrApiClientOptions {
  baseUrl: string;
  apiKey: string;
  timeoutMs?: number;
  dryRun?: boolean;
  fetchFn?: typeof fetch;
  sleepFn?: (ms: number) => Promise<void>;
  maxRetries?: number;
}

export class HttpSjrApiClient implements SjrApiClient {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly dryRun: boolean;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch;
  private readonly sleepFn: (ms: number) => Promise<void>;
  private readonly maxRetries: number;

  constructor(options: HttpSjrApiClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.apiKey = options.apiKey;
    this.dryRun = Boolean(options.dryRun);
    this.timeoutMs = options.timeoutMs ?? 15_000;
    this.fetchFn = options.fetchFn ?? fetch;
    this.sleepFn = options.sleepFn ?? defaultSleep;
    this.maxRetries = options.maxRetries ?? MAX_RETRIES;
  }

  private buildPreview(
    method: "POST" | "PATCH" | "DELETE",
    path: string,
    body?: unknown,
    idempotencyKey?: string,
  ): DryRunRequestPreview {
    const headers: Record<string, string> = {
      Authorization: "Bearer [REDACTED]",
      Accept: "application/json",
      "User-Agent": USER_AGENT,
      "X-SJR-Client": CLIENT_HEADER,
    };
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
    }
    if (idempotencyKey) {
      headers["Idempotency-Key"] = idempotencyKey;
    }
    return {
      dry_run: true,
      method,
      url: `${this.baseUrl}${path}`,
      headers,
      ...(body !== undefined ? { body } : {}),
    };
  }

  private async request<T>(params: {
    method: "GET" | "POST" | "PATCH" | "DELETE";
    path: string;
    query?: Record<string, string | number | boolean | undefined>;
    body?: unknown;
    idempotencyKey?: string;
  }): Promise<T> {
    const url = new URL(`${this.baseUrl}${params.path}`);
    if (params.query) {
      for (const [k, v] of Object.entries(params.query)) {
        if (v !== undefined && v !== "") {
          url.searchParams.set(k, String(v));
        }
      }
    }

    const canRetry =
      params.method === "GET" || Boolean(params.idempotencyKey);

    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.apiKey}`,
      Accept: "application/json",
      "User-Agent": USER_AGENT,
      "X-SJR-Client": CLIENT_HEADER,
    };
    if (params.body !== undefined) {
      headers["Content-Type"] = "application/json";
    }
    if (params.idempotencyKey) {
      headers["Idempotency-Key"] = params.idempotencyKey;
    }

    let attempt = 0;
    while (true) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);

      try {
        const res = await this.fetchFn(url.toString(), {
          method: params.method,
          headers,
          body:
            params.body !== undefined ? JSON.stringify(params.body) : undefined,
          signal: controller.signal,
          redirect: "error",
        });
        clearTimeout(timer);

        if (res.ok) {
          const text = await res.text();
          if (!text) return {} as T;
          return JSON.parse(text) as T;
        }

        let apiCode: string | undefined;
        let apiMessage: string | undefined;
        try {
          const errJson = (await res.json()) as {
            error?: { code?: string; message?: string };
          };
          apiCode = errJson?.error?.code;
          apiMessage = errJson?.error?.message;
        } catch {
          // Non-JSON error body
        }

        const retryAfterHeader = res.headers.get("retry-after");
        const retryAfterMs = parseRetryAfterMs(retryAfterHeader);
        const retryAfterSeconds =
          retryAfterMs !== undefined ? Math.ceil(retryAfterMs / 1000) : undefined;

        const retryableStatus = res.status === 429 || res.status >= 500;
        if (canRetry && retryableStatus && attempt < this.maxRetries) {
          const backoffMs =
            retryAfterMs ?? Math.min(4_000, 250 * 2 ** attempt);
          attempt += 1;
          await this.sleepFn(backoffMs);
          continue;
        }

        const mapped = mapHttpErrorToUserMessage({
          status: res.status,
          apiCode,
          apiMessage,
          retryAfterSeconds,
          apiKey: this.apiKey,
        });
        throw new SjrApiError({
          status: res.status,
          code: mapped.code,
          message: mapped.message,
          retryAfterSeconds,
        });
      } catch (err) {
        clearTimeout(timer);
        if (err instanceof SjrApiError) {
          throw err;
        }

        const isAbort =
          err instanceof Error &&
          (err.name === "AbortError" || err.name === "TimeoutError");

        if (canRetry && attempt < this.maxRetries) {
          const backoffMs = Math.min(4_000, 250 * 2 ** attempt);
          attempt += 1;
          await this.sleepFn(backoffMs);
          continue;
        }

        if (isAbort) {
          throw new SjrApiError({
            status: 504,
            code: "TIMEOUT",
            message: `Request to SJr Short timed out after ${this.timeoutMs}ms.`,
          });
        }

        const safeErr = redactSecrets(
          err instanceof Error ? err.message : String(err),
          this.apiKey,
        );
        throw new SjrApiError({
          status: 503,
          code: "NETWORK_ERROR",
          message: `Could not reach SJr Short API: ${safeErr}`,
        });
      }
    }
  }

  async getMe(): Promise<MeResponse> {
    return this.request<MeResponse>({ method: "GET", path: "/api/v1/me" });
  }

  async listLinks(params: {
    query?: string;
    tag?: string;
    status?: string;
    limit?: number;
    cursor?: string;
  }): Promise<LinkListResponse> {
    return this.request<LinkListResponse>({
      method: "GET",
      path: "/api/v1/links",
      query: {
        query: params.query,
        tag: params.tag,
        status: params.status,
        limit: params.limit,
        cursor: params.cursor,
      },
    });
  }

  async getLink(codeOrId: string): Promise<PublicLink> {
    return this.request<PublicLink>({
      method: "GET",
      path: `/api/v1/links/${encodeURIComponent(codeOrId)}`,
    });
  }

  async listTags(): Promise<TagItem[]> {
    const res = await this.request<{ items?: TagItem[]; data?: TagItem[] }>({
      method: "GET",
      path: "/api/v1/tags",
    });
    return res.items ?? res.data ?? [];
  }

  async listDomains(activeOnly = false): Promise<{
    domains: DomainItem[];
    defaultDomainId: number | null;
  }> {
    const res = await this.request<{
      domains?: DomainItem[];
      items?: DomainItem[];
      defaultDomainId?: number | null;
    }>({
      method: "GET",
      path: "/api/v1/domains",
      query: activeOnly ? { activeOnly: "true" } : undefined,
    });
    return {
      domains: res.domains ?? res.items ?? [],
      defaultDomainId: res.defaultDomainId ?? null,
    };
  }

  async getLinkStats(
    codeOrId: string,
    params: { range?: string; includeBots?: boolean },
  ): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>({
      method: "GET",
      path: `/api/v1/links/${encodeURIComponent(codeOrId)}/stats`,
      query: {
        range: params.range ?? "7d",
        includeBots: params.includeBots ? "1" : "0",
      },
    });
  }

  async getWorkspaceOverview(params: {
    range?: string;
  }): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>({
      method: "GET",
      path: "/api/v1/stats/overview",
      query: { range: params.range ?? "7d" },
    });
  }

  async createLink(
    body: {
      url: string;
      alias?: string;
      title?: string;
      tags?: string[];
      domain?: string | null;
      expires_at?: string;
    },
    idempotencyKey?: string,
  ): Promise<PublicLink | DryRunRequestPreview> {
    const key = idempotencyKey ?? crypto.randomUUID();
    if (this.dryRun) {
      return this.buildPreview("POST", "/api/v1/links", body, key);
    }
    return this.request<PublicLink>({
      method: "POST",
      path: "/api/v1/links",
      body,
      idempotencyKey: key,
    });
  }

  async updateLink(
    codeOrId: string,
    body: {
      url?: string;
      title?: string | null;
      tags?: string[];
      status?: "active" | "disabled" | "archived";
    },
  ): Promise<PublicLink | DryRunRequestPreview> {
    const path = `/api/v1/links/${encodeURIComponent(codeOrId)}`;
    if (this.dryRun) {
      return this.buildPreview("PATCH", path, body);
    }
    return this.request<PublicLink>({
      method: "PATCH",
      path,
      body,
    });
  }

  async bulkCreateLinks(
    items: Array<{
      url: string;
      alias?: string;
      title?: string;
      tags?: string[];
      domain?: string | null;
      expires_at?: string;
    }>,
    idempotencyKey?: string,
  ): Promise<BulkCreateResponse | DryRunRequestPreview> {
    const key = idempotencyKey ?? crypto.randomUUID();
    const payload = { items };
    if (this.dryRun) {
      return this.buildPreview("POST", "/api/v1/links/bulk-create", payload, key);
    }
    return this.request<BulkCreateResponse>({
      method: "POST",
      path: "/api/v1/links/bulk-create",
      body: payload,
      idempotencyKey: key,
    });
  }

  async deleteLink(
    codeOrId: string,
  ): Promise<DeleteLinkResponse | DryRunRequestPreview> {
    const path = `/api/v1/links/${encodeURIComponent(codeOrId)}`;
    if (this.dryRun) {
      return this.buildPreview("DELETE", path);
    }
    return this.request<DeleteLinkResponse>({
      method: "DELETE",
      path,
    });
  }
}

