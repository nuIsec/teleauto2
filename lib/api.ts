export interface ApiErrorDetails {
  code: string;
  message: string;
  retryable: boolean;
}

export class ApiError extends Error {
  status: number;
  code: string;
  retryable: boolean;
  requestId?: string;
  data?: Record<string, unknown>;

  constructor(
    message: string,
    status: number,
    data?: Record<string, unknown>,
    options?: {
      code?: string;
      retryable?: boolean;
      requestId?: string;
    },
  ) {
    super(message);
    this.status = status;
    this.data = data;
    this.code = options?.code || 'API_ERROR';
    this.retryable = Boolean(options?.retryable);
    this.requestId = options?.requestId;
  }
}

export function extractApiError(
  json: Record<string, unknown>,
  status: number,
): {
  message: string;
  code: string;
  retryable: boolean;
  requestId?: string;
} {
  const requestId =
    typeof json.requestId === 'string' ? json.requestId : undefined;

  if (typeof json.error === 'string' && json.error.trim()) {
    return {
      message: json.error,
      code: 'API_ERROR',
      retryable: status >= 500 || status === 429,
      requestId,
    };
  }

  if (json.error && typeof json.error === 'object') {
    const errObj = json.error as Partial<ApiErrorDetails>;
    return {
      message:
        typeof errObj.message === 'string' && errObj.message.trim()
          ? errObj.message
          : `Request failed (${status})`,
      code:
        typeof errObj.code === 'string' && errObj.code.trim()
          ? errObj.code
          : 'API_ERROR',
      retryable: Boolean(errObj.retryable),
      requestId,
    };
  }

  return {
    message: `Request failed (${status})`,
    code: 'API_ERROR',
    retryable: status >= 500 || status === 429,
    requestId,
  };
}

export async function apiRequest<T>(
  url: string,
  options: RequestInit = {},
): Promise<T> {
  const headers = new Headers(options.headers);
  headers.set('X-Requested-With', 'XMLHttpRequest');
  if (
    options.body &&
    !(options.body instanceof FormData) &&
    !headers.has('Content-Type')
  ) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(url, {
    ...options,
    headers,
    credentials: 'include',
  });

  const contentType = res.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    if (!res.ok) {
      throw new ApiError(`Request failed (${res.status})`, res.status);
    }
    return {} as T;
  }

  const json = (await res.json()) as Record<string, unknown>;
  if (!res.ok) {
    const parsed = extractApiError(json, res.status);
    throw new ApiError(parsed.message, res.status, json, {
      code: parsed.code,
      retryable: parsed.retryable,
      requestId: parsed.requestId,
    });
  }

  return json as T;
}

export async function apiRequestData<T>(
  url: string,
  options: RequestInit = {},
): Promise<T> {
  const json = await apiRequest<Record<string, unknown>>(url, options);
  if (json && json.success === true && 'data' in json && json.data !== undefined) {
    return json.data as T;
  }
  return json as unknown as T;
}

export function formatDate(ms: number | null | undefined): string {
  if (!ms) return '—';
  return new Date(ms).toISOString().slice(0, 10);
}

export function formatDateTime(ms: number | string | null | undefined): string {
  if (!ms) return '—';
  const date = typeof ms === 'string' ? new Date(ms) : new Date(ms);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
}

export function formatCurrency(cents: number, currency = 'USD'): string {
  if (cents === 0) return '$0';
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency,
    maximumFractionDigits: cents % 100 === 0 ? 0 : 2,
  }).format(cents / 100);
}
