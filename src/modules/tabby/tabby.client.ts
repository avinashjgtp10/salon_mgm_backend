import axios, { AxiosRequestConfig } from 'axios';
import logger from '../../config/logger';
import { TabbyRegion } from './tabby.types';

const TIMEOUT_MS = 15_000;
// Tabby asks for exponential backoff + jitter on 429 and says 5xx is retryable.
const BACKOFF_MS = [500, 1500];

export const TABBY_BASE_URLS: Record<TabbyRegion, string> = {
  UAE: 'https://api.tabby.ai',
  KSA: 'https://api.tabby.sa',
};

/** Two decimals for AED/SAR, as Tabby requires ("100.00", never 10000). */
export function toTabbyAmount(value: number | string): string {
  const n = Number(value);
  if (!Number.isFinite(n)) throw new Error('Invalid amount');
  return n.toFixed(2);
}

/**
 * A failed Tabby call. `ambiguous` = no response was received (timeout / reset),
 * so the request MAY have been processed — callers must not blindly repeat a
 * non-idempotent call (checkout creation) and should check status instead.
 */
export class TabbyApiError extends Error {
  status: number | null;
  errorType: string | null;
  ambiguous: boolean;
  constructor(message: string, opts: { status?: number | null; errorType?: string | null; ambiguous?: boolean } = {}) {
    super(message);
    this.name = 'TabbyApiError';
    this.status = opts.status ?? null;
    this.errorType = opts.errorType ?? null;
    this.ambiguous = opts.ambiguous ?? false;
  }
}

export type TabbyRequest = {
  baseUrl: string;
  secretKey: string;
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  path: string;
  body?: unknown;
  query?: Record<string, string | number>;
  headers?: Record<string, string>;
  /** Safe to send again after a timeout / 5xx. Capture + refund (stable reference_id) and GETs only. */
  retryable?: boolean;
  /** Log label — never the URL with ids, never headers or body. */
  label: string;
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Tabby's error body -> a short message. Never echoes the request. */
function describe(data: any, status: number): string {
  const first = Array.isArray(data?.errors) && data.errors[0]
    ? `${data.errors[0].field ?? ''} ${data.errors[0].code ?? ''}`.trim()
    : '';
  return String(data?.error || first || `Tabby responded ${status}`).slice(0, 200);
}

export async function tabbyRequest<T = any>(req: TabbyRequest): Promise<T> {
  const config: AxiosRequestConfig = {
    method: req.method,
    url: `${req.baseUrl}${req.path}`,
    params: req.query,
    data: req.body,
    timeout: TIMEOUT_MS,
    headers: {
      Authorization: `Bearer ${req.secretKey}`,
      'Content-Type': 'application/json',
      ...(req.headers ?? {}),
    },
    // We branch on status ourselves.
    validateStatus: () => true,
  };

  for (let attempt = 0; ; attempt++) {
    try {
      const res = await axios.request(config);
      if (res.status >= 200 && res.status < 300) return res.data as T;

      // 429: Tabby rejected it before doing anything, so repeating is always safe.
      // 5xx: only when the operation is idempotent.
      const retriable = res.status === 429 || (res.status >= 500 && req.retryable === true);
      if (retriable && attempt < BACKOFF_MS.length) {
        await sleep(BACKOFF_MS[attempt] + Math.floor(Math.random() * 250));
        continue;
      }
      logger.warn('[tabby] request failed', { label: req.label, status: res.status, errorType: res.data?.errorType });
      throw new TabbyApiError(describe(res.data, res.status), { status: res.status, errorType: res.data?.errorType ?? null });
    } catch (err: any) {
      if (err instanceof TabbyApiError) throw err;
      // No response at all: timeout, reset, DNS. Outcome unknown unless it never left.
      const neverSent = ['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ERR_INVALID_URL'].includes(err?.code);
      if (req.retryable === true && !neverSent && attempt < BACKOFF_MS.length) {
        await sleep(BACKOFF_MS[attempt] + Math.floor(Math.random() * 250));
        continue;
      }
      logger.warn('[tabby] no response', { label: req.label, code: err?.code });
      throw new TabbyApiError('Could not reach Tabby', { ambiguous: !neverSent });
    }
  }
}
