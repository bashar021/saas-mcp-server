export type MembershipRole = "OWNER" | "ADMIN" | "MEMBER" | "VIEWER";

export interface SessionUser {
  id: string;
  name: string;
  email: string;
}

export interface OrganizationSummary {
  id: string;
  name: string;
  slug: string;
  plan?: string;
  status?: string;
  role: MembershipRole;
  joinedAt?: string;
}

export interface LoginResult {
  accessToken: string;
  expiresAt: string;
  user: SessionUser;
  organization: {
    id: string;
    name: string;
    slug: string;
    role: MembershipRole;
  };
}

export interface MfaChallenge {
  mfaRequired: true;
  mfaToken: string;
  methods: ("totp" | "webauthn" | "recovery")[];
}

export interface OrganizationMember {
  userId: string;
  role: MembershipRole;
  status: string;
  invitedAt: string | null;
  joinedAt: string | null;
  createdAt: string;
  user: { name: string | null; email: string; status: string };
}

export interface ApiKeyRecord {
  id: string;
  name: string;
  keyPrefix: string;
  permissions: string[];
  expiresAt: string | null;
  revokedAt: string | null;
  lastUsedAt: string | null;
  createdAt: string;
}

export interface CreatedApiKey {
  id: string;
  key: string;
  prefix: string;
  name: string;
}

interface ApiErrorBody {
  error?: { message?: string; code?: string };
  message?: string | string[];
}

const API_BASE = (import.meta.env.VITE_MCP_API_URL || "/api/v1").replace(
  /\/$/,
  "",
);
let currentAccessToken: string | null = null;
let refreshing: Promise<LoginResult | null> | null = null;

export function setAccessToken(token: string | null): void {
  currentAccessToken = token;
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
      await fetch(`${API_BASE}/organizations`, { credentials: "include" });
      const token = csrfToken();
      const response = await fetch(`${API_BASE}/auth/refresh`, {
        method: "POST",
        credentials: "include",
        headers: token ? { "X-CSRF-Token": token } : {},
      });
      if (!response.ok) return null;
      const session = (await response.json()) as LoginResult;
      setAccessToken(session.accessToken);
      return session;
    } catch {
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

  let response = await fetch(`${API_BASE}${path}`, {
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
      response = await fetch(`${API_BASE}${path}`, {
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

export async function loginRequest(
  email: string,
  password: string,
  rememberMe: boolean,
) {
  const response = await fetch(`${API_BASE}/auth/login`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password, rememberMe }),
  });
  const data = (await response.json().catch(() => ({}))) as
    LoginResult | MfaChallenge | ApiErrorBody;
  if (!response.ok) {
    const payload = data as ApiErrorBody;
    throw new Error(
      payload.error?.message ??
        payload.message?.toString() ??
        `Sign in failed (${response.status})`,
    );
  }
  return data as LoginResult | MfaChallenge;
}

export function isMfaChallenge(
  value: LoginResult | MfaChallenge,
): value is MfaChallenge {
  return "mfaRequired" in value && value.mfaRequired;
}

export function apiBaseUrl(): string {
  return API_BASE;
}
