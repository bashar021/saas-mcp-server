import { ForbiddenException } from "@nestjs/common";
import type { NextFunction, Request, Response } from "express";
import { CsrfMiddleware } from "../src/auth/csrf.middleware";

function buildResponse(): Response & { cookie: jest.Mock } {
  return { cookie: jest.fn() } as unknown as Response & { cookie: jest.Mock };
}

describe("CsrfMiddleware", () => {
  beforeAll(() => {
    Object.assign(process.env, {
      NODE_ENV: "test",
      DATABASE_URL: "postgresql://test:test@localhost:5432/test",
    });
  });

  const middleware = new CsrfMiddleware();

  it("sets a CSRF cookie on a safe GET request when none exists yet", () => {
    const request = {
      method: "GET",
      cookies: {},
      header: () => undefined,
    } as unknown as Request;
    const response = buildResponse();
    const next: NextFunction = jest.fn();

    middleware.use(request, response, next);

    expect(response.cookie).toHaveBeenCalledWith(
      "__mcp_csrf",
      expect.any(String),
      expect.objectContaining({ httpOnly: false }),
    );
    expect(next).toHaveBeenCalled();
  });

  it("does not overwrite an existing CSRF cookie", () => {
    const request = {
      method: "GET",
      cookies: { __mcp_csrf: "existing-token" },
      header: () => undefined,
    } as unknown as Request;
    const response = buildResponse();
    const next: NextFunction = jest.fn();

    middleware.use(request, response, next);

    expect(response.cookie).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalled();
  });

  it("does not enforce CSRF on a public auth route (e.g. login/register)", () => {
    // AUTH plan section 17: these routes never rely on an existing cookie
    // session, so a fresh request with no CSRF cookie yet must not be
    // blocked — unlike /auth/refresh below.
    const request = {
      method: "POST",
      path: "/api/v1/auth/login",
      cookies: {},
      header: () => undefined,
    } as unknown as Request;
    const response = buildResponse();
    const next: NextFunction = jest.fn();

    middleware.use(request, response, next);

    expect(next).toHaveBeenCalled();
  });

  it("skips the CSRF check on an enforced path for Bearer-authenticated requests", () => {
    const request = {
      method: "POST",
      path: "/api/v1/auth/logout",
      cookies: {},
      header: (name: string) =>
        name === "authorization" ? "Bearer abc.def.ghi" : undefined,
    } as unknown as Request;
    const response = buildResponse();
    const next: NextFunction = jest.fn();

    middleware.use(request, response, next);

    expect(next).toHaveBeenCalled();
  });

  it("rejects a cookie-authenticated mutation on an enforced path with no CSRF header", () => {
    const request = {
      method: "POST",
      path: "/api/v1/auth/refresh",
      cookies: { __mcp_csrf: "the-token" },
      header: () => undefined,
    } as unknown as Request;
    const response = buildResponse();

    expect(() => middleware.use(request, response, jest.fn())).toThrow(
      ForbiddenException,
    );
  });

  it("rejects a mismatched double-submit token on an enforced path", () => {
    const request = {
      method: "POST",
      path: "/api/v1/auth/refresh",
      cookies: { __mcp_csrf: "cookie-value" },
      header: (name: string) =>
        name === "x-csrf-token" ? "different-value" : undefined,
    } as unknown as Request;
    const response = buildResponse();

    expect(() => middleware.use(request, response, jest.fn())).toThrow(
      ForbiddenException,
    );
  });

  it("accepts a matching double-submit token on an enforced path", () => {
    const request = {
      method: "POST",
      path: "/api/v1/auth/refresh",
      cookies: { __mcp_csrf: "matching-value" },
      header: (name: string) =>
        name === "x-csrf-token" ? "matching-value" : undefined,
    } as unknown as Request;
    const response = buildResponse();
    const next: NextFunction = jest.fn();

    middleware.use(request, response, next);

    expect(next).toHaveBeenCalled();
  });
});
