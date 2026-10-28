import { randomBytes, timingSafeEqual } from "node:crypto";
import {
  ForbiddenException,
  Injectable,
  type NestMiddleware,
} from "@nestjs/common";
import type { NextFunction, Request, Response } from "express";
import { loadEnvironment } from "../config/environment";

const CSRF_COOKIE_NAME = "__mcp_csrf";
const CSRF_HEADER_NAME = "x-csrf-token";
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

// Only these paths can be driven by an ambient, browser-attached cookie with
// no Bearer token present (refresh is always cookie-only; logout/logout-all
// accept either). Every other auth route — register, login,
// forgot-password, reset-password, verify-email, resend-verification — is
// public-by-design or Bearer-authenticated and never relies on an existing
// authenticated cookie, so a cross-site POST to them cannot act "as" a
// victim the way CSRF attacks require; enforcing the check there too only
// blocks a fresh session that has no CSRF cookie yet.
const CSRF_ENFORCED_PATHS = new Set([
  "/api/v1/auth/refresh",
  "/api/v1/auth/logout",
  "/api/v1/auth/logout-all",
]);

/**
 * AUTH plan section 17: double-submit cookie CSRF protection. Applied
 * globally (configure-application.ts) so any safe GET anywhere in the API
 * can seed the CSRF cookie before a client ever calls a protected path —
 * enforcement itself is scoped to CSRF_ENFORCED_PATHS above, not to where
 * the middleware is mounted.
 */
@Injectable()
export class CsrfMiddleware implements NestMiddleware {
  use(request: Request, response: Response, next: NextFunction): void {
    if (SAFE_METHODS.has(request.method)) {
      if (
        !(request.cookies as Record<string, string> | undefined)?.[
          CSRF_COOKIE_NAME
        ]
      ) {
        response.cookie(CSRF_COOKIE_NAME, randomBytes(32).toString("hex"), {
          httpOnly: false, // must be readable by client script to echo in the header
          secure: loadEnvironment().NODE_ENV === "production",
          sameSite: "strict",
          path: "/",
        });
      }
      next();
      return;
    }

    if (!CSRF_ENFORCED_PATHS.has(request.path)) {
      next();
      return;
    }

    if (request.header("authorization")?.startsWith("Bearer ")) {
      next();
      return;
    }

    const cookieToken = (
      request.cookies as Record<string, string> | undefined
    )?.[CSRF_COOKIE_NAME];
    const headerToken = request.header(CSRF_HEADER_NAME);
    const cookieBuffer = Buffer.from(cookieToken ?? "", "utf8");
    const headerBuffer = Buffer.from(headerToken ?? "", "utf8");
    if (
      !cookieToken ||
      !headerToken ||
      cookieBuffer.length !== headerBuffer.length ||
      !timingSafeEqual(cookieBuffer, headerBuffer)
    ) {
      throw new ForbiddenException("CSRF token mismatch");
    }
    next();
  }
}
