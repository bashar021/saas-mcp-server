import { createHash } from "node:crypto";
import { Injectable, type ExecutionContext } from "@nestjs/common";
import { ThrottlerGuard } from "@nestjs/throttler";
import type { Request } from "express";

/**
 * AUTH plan section 21: stricter, endpoint-specific rate limiting for auth
 * routes, separate from GatewayModule's global per-IP throttle (which still
 * applies in addition — this guard is defense in depth, not a replacement).
 * Reuses @nestjs/throttler rather than a parallel in-memory limiter; the
 * tracker composition below is intentionally route-specific because the
 * plan's own rate-limit table keys different endpoints differently (email+IP
 * for login, IP alone for register, a session signal for refresh).
 */
@Injectable()
export class AuthRateLimitGuard extends ThrottlerGuard {
  protected override async getTracker(
    req: Record<string, unknown>,
  ): Promise<string> {
    const request = req as unknown as Request;
    const path =
      (request.route as { path?: string } | undefined)?.path ??
      request.path ??
      "";
    const ip = request.ip ?? request.socket?.remoteAddress ?? "unknown";
    const body = request.body as Record<string, unknown> | undefined;

    if (path.endsWith("/login")) {
      const email =
        typeof body?.email === "string" ? body.email.toLowerCase().trim() : "";
      return `${email}:${ip}`;
    }
    if (
      path.endsWith("/forgot-password") ||
      path.endsWith("/resend-verification")
    ) {
      const email =
        typeof body?.email === "string" ? body.email.toLowerCase().trim() : "";
      return email || ip;
    }
    if (path.endsWith("/refresh")) {
      const cookies = request.cookies as Record<string, string> | undefined;
      const token = cookies?.__mcp_refresh;
      return token ? createHash("sha256").update(token).digest("hex") : ip;
    }
    // AM plan section 12: magic-link requests are keyed by email, same as
    // password reset — the attack this limits (email bombing) is per
    // recipient, not per sender IP.
    if (path.endsWith("/auth/magic-link")) {
      const email =
        typeof body?.email === "string" ? body.email.toLowerCase().trim() : "";
      return email || ip;
    }
    // AM plan section 9/12: keyed by the mfaToken itself (one in-flight
    // challenge), not by IP — a brute-force attempt against a single stolen
    // mfaToken must be throttled regardless of how many IPs it's tried from.
    if (path.endsWith("/mfa/verify")) {
      const mfaToken = typeof body?.mfaToken === "string" ? body.mfaToken : "";
      return mfaToken
        ? createHash("sha256").update(mfaToken).digest("hex")
        : ip;
    }
    // register, reset-password, verify-email, OAuth/SAML callbacks, magic-link
    // verify: IP-only per the rate-limit table.
    return ip;
  }

  protected override generateKey(
    _context: ExecutionContext,
    tracker: string,
    throttlerName: string,
  ): string {
    return `auth:${throttlerName}:${tracker}`;
  }
}
