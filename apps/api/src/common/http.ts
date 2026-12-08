/**
 * Thin fetch wrapper used by all social providers. Normalises provider errors into ProviderError,
 * flags transient failures (429 / 5xx / network) so the publisher can retry them, and applies a timeout.
 */
export class ProviderError extends Error {
  constructor(
    message: string,
    public readonly status = 0,
    public readonly transient = false,
    public readonly authError = false,
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}

/** Meta Graph error codes that are safe to retry later (rate limits, temporary outages). */
const META_TRANSIENT_CODES = new Set([1, 2, 4, 17, 32, 341, 613, 80001, 80002, 80004, 80005, 80006, 80008]);

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  query?: Record<string, string | number | boolean | undefined | null>;
  headers?: Record<string, string>;
  json?: unknown;
  form?: Record<string, string>;
  body?: BodyInit;
  timeoutMs?: number;
  raw?: boolean;
}

export function withQuery(url: string, query?: RequestOptions['query']) {
  if (!query) return url;
  const u = new URL(url);
  for (const [k, v] of Object.entries(query)) {
    if (v !== undefined && v !== null) u.searchParams.set(k, String(v));
  }
  return u.toString();
}

function extractMessage(data: any, fallback: string): string {
  if (!data) return fallback;
  if (typeof data === 'string') return data.slice(0, 300);
  return (
    data.error?.message ||
    data.error_description ||
    data.detail ||
    data.title ||
    data.message ||
    data.errors?.[0]?.message ||
    data.errors?.[0]?.detail ||
    (typeof data.error === 'string' ? data.error : null) ||
    fallback
  );
}

export async function request<T = any>(url: string, opts: RequestOptions = {}): Promise<T> {
  const res = await requestRaw(url, opts);
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  if (!text) return undefined as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    return text as unknown as T;
  }
}

export async function requestRaw(url: string, opts: RequestOptions = {}): Promise<Response> {
  const headers: Record<string, string> = { Accept: 'application/json', ...(opts.headers ?? {}) };
  let body: BodyInit | undefined = opts.body;
  if (opts.json !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(opts.json);
  } else if (opts.form) {
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
    body = new URLSearchParams(opts.form).toString();
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 30_000);
  let res: Response;
  try {
    res = await fetch(withQuery(url, opts.query), {
      method: opts.method ?? 'GET',
      headers,
      body,
      signal: controller.signal,
    });
  } catch (err: any) {
    throw new ProviderError(
      err?.name === 'AbortError' ? 'Request to provider timed out' : `Network error: ${err?.message}`,
      0,
      true,
    );
  } finally {
    clearTimeout(timer);
  }

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    let data: any = text;
    try {
      data = JSON.parse(text);
    } catch {
      /* keep text */
    }
    let message = extractMessage(data, `Provider request failed with status ${res.status}`);
    const meta = data?.error && typeof data.error === 'object' ? data.error : null;
    const metaCode: number | undefined = meta?.code;
    // Meta sends rate limits / temporary errors as HTTP 400/403 with these codes, not 429.
    const metaTransient = Boolean(meta?.is_transient) || (metaCode !== undefined && META_TRANSIENT_CODES.has(metaCode));
    // 190 = token invalid/expired, 102 = session expired.
    const metaAuth = metaCode === 190 || metaCode === 102;
    // 10 and 200-299 = permission not granted, or the app lacks Advanced Access for it.
    const metaPermission = metaCode === 10 || (metaCode !== undefined && metaCode >= 200 && metaCode <= 299);
    if (metaPermission) {
      message =
        `${message} — Reconnect the account and allow every permission. ` +
        `If it still fails for users who are not admins/testers of the Meta app, the permission needs Advanced Access (App Review).`;
    }
    if (meta?.fbtrace_id) message = `${message} [code ${metaCode ?? '?'}${meta.error_subcode ? '/' + meta.error_subcode : ''}, fbtrace ${meta.fbtrace_id}]`;
    throw new ProviderError(
      message,
      res.status,
      res.status === 429 || res.status >= 500 || metaTransient,
      res.status === 401 || metaAuth,
    );
  }
  return res;
}

/** Download a media file into memory (needed by providers that require binary uploads). */
export async function downloadMedia(url: string): Promise<{ buffer: Buffer; mimeType: string }> {
  const res = await requestRaw(url, { headers: { Accept: '*/*' }, timeoutMs: 120_000 });
  const buffer = Buffer.from(await res.arrayBuffer());
  return { buffer, mimeType: res.headers.get('content-type') ?? 'application/octet-stream' };
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
