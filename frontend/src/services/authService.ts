import { api, apiBaseUrl, fetchApi } from "./httpClient";
import type { LoginResult, MfaChallenge } from "../types/auth";

interface ApiErrorBody { error?: { message?: string }; message?: string | string[] }

export async function registerWithInvitation(values: {
  email: string;
  name: string;
  password: string;
  invitationToken: string;
}): Promise<{ message: string }> {
  const response = await fetchApi(`${apiBaseUrl()}/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(values),
  });
  const data = await response.json().catch(() => ({})) as { message?: string | string[] } & ApiErrorBody;
  if (!response.ok) {
    throw new Error(data.error?.message ?? (Array.isArray(data.message) ? data.message.join(", ") : data.message) ?? `Account setup failed (${response.status})`);
  }
  return data as { message: string };
}

export async function loginRequest(email: string, password: string, rememberMe: boolean): Promise<LoginResult | MfaChallenge> {
  const response = await fetchApi(`${apiBaseUrl()}/auth/login`, {
    method: "POST", credentials: "include", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password, rememberMe }),
  });
  const data = await response.json().catch(() => ({})) as LoginResult | MfaChallenge | ApiErrorBody;
  if (!response.ok) {
    const body = data as ApiErrorBody;
    throw new Error(body.error?.message ?? (Array.isArray(body.message) ? body.message.join(", ") : body.message) ?? `Sign in failed (${response.status})`);
  }
  return data as LoginResult | MfaChallenge;
}

export function verifyMfa(mfaToken: string, code: string, method: "totp" | "recovery") {
  return api.post<LoginResult>("/auth/mfa/verify", { mfaToken, method, code });
}

export function verifyWebAuthn(mfaToken: string, assertionResponse: unknown) {
  return api.post<LoginResult>("/auth/mfa/verify", { mfaToken, method: "webauthn", assertionResponse });
}
