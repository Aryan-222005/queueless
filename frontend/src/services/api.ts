import { useAuthStore } from "../stores/auth";

export class ApiError extends Error {
  status: number;
  code: string;
  details: any;
  constructor(status: number, code: string, message: string, details?: any) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

let refreshPromise: Promise<string | null> | null = null;

export async function refreshAccessToken(): Promise<string | null> {
  if (!refreshPromise) {
    refreshPromise = (async () => {
      try {
        const res = await fetch("/api/v1/auth/refresh", {
          method: "POST",
          credentials: "include",
          headers: { "X-Requested-With": "queueless" },
        });
        if (!res.ok) {
          useAuthStore.getState().clearSession();
          return null;
        }
        const data = await res.json();
        useAuthStore.getState().setSession(data.user, data.access_token);
        return data.access_token as string;
      } catch {
        useAuthStore.getState().setInitialized();
        return null;
      } finally {
        refreshPromise = null;
      }
    })();
  }
  return refreshPromise;
}

interface FetchOpts {
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
  skipAuthRetry?: boolean;
  signal?: AbortSignal;
}

export async function api<T = any>(path: string, opts: FetchOpts = {}): Promise<T> {
  const { method = "GET", body, headers = {}, skipAuthRetry = false, signal } = opts;
  const token = useAuthStore.getState().accessToken;
  const reqHeaders: Record<string, string> = { ...headers };
  if (body !== undefined) reqHeaders["Content-Type"] = "application/json";
  if (token) reqHeaders["Authorization"] = `Bearer ${token}`;

  const res = await fetch(`/api/v1${path}`, {
    method,
    credentials: "include",
    cache: path.startsWith("/places/") || path.startsWith("/routing/") ? "no-store" : "default",
    headers: reqHeaders,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal,
  });

  if (res.status === 401 && !skipAuthRetry && !path.startsWith("/auth/")) {
    const newToken = await refreshAccessToken();
    if (newToken) {
      return api<T>(path, { ...opts, skipAuthRetry: true });
    }
  }

  if (res.status === 204) return undefined as T;
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) {
    const err = data?.error;
    throw new ApiError(res.status, err?.code || "request_failed", err?.message || "Request failed.", err?.details);
  }
  return data as T;
}
