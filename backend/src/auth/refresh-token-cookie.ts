import type { CookieOptions } from "express";

/** AUTH plan section 7: opaque refresh token, HttpOnly cookie, scoped to the
 * refresh/logout endpoints only (not sent on every request). */
export const REFRESH_TOKEN_COOKIE_NAME = "__mcp_refresh";

/**
 * Path is scoped to the versioned auth router (`/api/v1/auth`), not the
 * plan's literal `/auth/refresh` — this project prefixes every route with
 * `/api/v1` (see configure-application.ts), which postdates this plan.
 */
export const REFRESH_TOKEN_COOKIE_PATH = "/api/v1/auth";

export function refreshTokenCookieOptions(
  maxAgeMs: number,
  isProduction: boolean,
): CookieOptions {
  return {
    httpOnly: true,
    secure: isProduction,
    sameSite: "strict",
    path: REFRESH_TOKEN_COOKIE_PATH,
    maxAge: maxAgeMs,
  };
}

export function clearedRefreshTokenCookieOptions(
  isProduction: boolean,
): CookieOptions {
  return {
    httpOnly: true,
    secure: isProduction,
    sameSite: "strict",
    path: REFRESH_TOKEN_COOKIE_PATH,
    maxAge: 0,
  };
}
