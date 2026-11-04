import type { LoginResult } from "../types/auth";

interface ApiErrorBody {
  error?: { message?: string; code?: string };
  message?: string | string[];
}

const API_BASE = (import.meta.env.VITE_MCP_API_URL || "/api/v1").replace(
  /\/$/,
  "",
);
const API_TIMEOUT_MS = 12_000;
let currentAccessToken: string | null = null;
let refreshing: Promise<LoginResult | null> | null = null;
let sessionEvents: {
  refreshed(session: LoginResult): void;
  expired(): void;
} | null = null;

export function setAccessToken(token: string | null): void {
  currentAccessToken = token;
}

export function setSessionEvents(
  events: typeof sessionEvents,
): void {
  sessionEvents = events;
}

export async function fetchApi(
  input: RequestInfo | URL,
  init: RequestInit = {},
): Promise<Response> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), API_TIMEOUT_MS);
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error("The server did not respond within 12 seconds. Please try again.");
    }
    throw error;
  } finally {
    window.clearTimeout(timeout);
  }
}

function csrfToken(): string | null {
  const value = document.cookie
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith("__mcp_csrf="))
    ?.slice("__mcp_csrf=".length);
  return value ? decodeURIComponent(value) : null;
}

async function requestRefresh(): Promise<LoginResult | null> {
  if (refreshing) return refreshing;
  refreshing = (async () => {
    try {
      // Any safe API request seeds the double-submit CSRF cookie.
      await fetchApi(`${API_BASE}/organizations`, { credentials: "include" });
      const token = csrfToken();
      const response = await fetchApi(`${API_BASE}/auth/refresh`, {
        method: "POST",
        credentials: "include",
        headers: token ? { "X-CSRF-Token": token } : {},
      });
      if (!response.ok) {
        sessionEvents?.expired();
        return null;
      }
      const session = (await response.json()) as LoginResult;
      setAccessToken(session.accessToken);
      sessionEvents?.refreshed(session);
      return session;
    } catch {
      sessionEvents?.expired();
      return null;
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

export function refreshSession(): Promise<LoginResult | null> {
  return requestRefresh();
}

async function send<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  if (currentAccessToken) {
    headers.set("Authorization", `Bearer ${currentAccessToken}`);
  }

  let response = await fetchApi(`${API_BASE}${path}`, {
    ...init,
    headers,
    credentials: "include",
  });

  if (
    response.status === 401 &&
    currentAccessToken &&
    path !== "/auth/refresh"
  ) {
    const refreshed = await requestRefresh();
    if (refreshed) {
      headers.set("Authorization", `Bearer ${refreshed.accessToken}`);
      response = await fetchApi(`${API_BASE}${path}`, {
        ...init,
        headers,
        credentials: "include",
      });
    } else {
      setAccessToken(null);
    }
  }

  if (!response.ok) {
    const payload = (await response.json().catch(() => ({}))) as ApiErrorBody;
    const message = payload.error?.message ?? payload.message;
    throw new Error(
      Array.isArray(message)
        ? message.join(", ")
        : message || `Request failed (${response.status})`,
    );
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

export const api = {
  get: <T>(path: string) => send<T>(path),
  post: <T>(path: string, body?: unknown) =>
    send<T>(path, {
      method: "POST",
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  patch: <T>(path: string, body: unknown) =>
    send<T>(path, { method: "PATCH", body: JSON.stringify(body) }),
  delete: <T>(path: string) => send<T>(path, { method: "DELETE" }),
};

export function apiBaseUrl(): string {
  return API_BASE;
}
