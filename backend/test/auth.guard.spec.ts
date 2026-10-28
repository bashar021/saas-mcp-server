import type { ExecutionContext } from "@nestjs/common";
import { UnauthorizedException } from "@nestjs/common";
import type { Reflector } from "@nestjs/core";
import { AuthGuard } from "../src/auth/auth.guard";
import type { JwtVerificationService } from "../src/auth/jwt-verification.service";
import type { ApiKeyService } from "../src/auth/api-key/api-key.service";
import type { SessionService } from "../src/session/session.service";

function buildContext(request: Record<string, unknown>): ExecutionContext {
  return {
    switchToHttp: () => ({ getRequest: () => request }),
    getHandler: () => undefined,
    getClass: () => undefined,
  } as unknown as ExecutionContext;
}

function mockApiKeyService(): ApiKeyService {
  return { verifyAndResolvePrincipal: jest.fn() } as unknown as ApiKeyService;
}

function mockSessionService(): SessionService {
  return {
    validateAccessPrincipal: jest.fn().mockImplementation((value) => value),
  } as unknown as SessionService;
}

describe("AuthGuard", () => {
  it("skips verification entirely on a @Public() route", async () => {
    const reflector = { getAllAndOverride: () => true } as unknown as Reflector;
    const jwtVerificationService = {
      verifyAccessToken: jest.fn(),
    } as unknown as JwtVerificationService;
    const apiKeyService = mockApiKeyService();
    const guard = new AuthGuard(
      reflector,
      jwtVerificationService,
      apiKeyService,
      mockSessionService(),
    );

    const request: Record<string, unknown> = { header: () => undefined };
    await expect(guard.canActivate(buildContext(request))).resolves.toBe(true);
    expect(jwtVerificationService.verifyAccessToken).not.toHaveBeenCalled();
  });

  it("rejects a request with no Authorization header", async () => {
    const reflector = {
      getAllAndOverride: () => false,
    } as unknown as Reflector;
    const jwtVerificationService = {
      verifyAccessToken: jest.fn(),
    } as unknown as JwtVerificationService;
    const guard = new AuthGuard(
      reflector,
      jwtVerificationService,
      mockApiKeyService(),
      mockSessionService(),
    );

    const request: Record<string, unknown> = { header: () => undefined };
    await expect(guard.canActivate(buildContext(request))).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it("rejects a malformed Authorization header", async () => {
    const reflector = {
      getAllAndOverride: () => false,
    } as unknown as Reflector;
    const jwtVerificationService = {
      verifyAccessToken: jest.fn(),
    } as unknown as JwtVerificationService;
    const guard = new AuthGuard(
      reflector,
      jwtVerificationService,
      mockApiKeyService(),
      mockSessionService(),
    );

    const request: Record<string, unknown> = { header: () => "Token abc" };
    await expect(guard.canActivate(buildContext(request))).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it("attaches the verified principal to the request on success", async () => {
    const reflector = {
      getAllAndOverride: () => false,
    } as unknown as Reflector;
    const jwtVerificationService = {
      verifyAccessToken: jest.fn().mockResolvedValue({
        sub: "user-1",
        org_id: "org-1",
        role: "OWNER",
        sid: "session-1",
        email: "user@example.com",
      }),
    } as unknown as JwtVerificationService;
    const guard = new AuthGuard(
      reflector,
      jwtVerificationService,
      mockApiKeyService(),
      mockSessionService(),
    );

    const request: Record<string, unknown> = {
      header: () => "Bearer valid.token.here",
    };
    await expect(guard.canActivate(buildContext(request))).resolves.toBe(true);
    expect(request.user).toEqual({
      userId: "user-1",
      organizationId: "org-1",
      role: "OWNER",
      sessionId: "session-1",
      email: "user@example.com",
    });
  });

  it("propagates the verification service's rejection reason", async () => {
    const reflector = {
      getAllAndOverride: () => false,
    } as unknown as Reflector;
    const jwtVerificationService = {
      verifyAccessToken: jest
        .fn()
        .mockRejectedValue(new UnauthorizedException("Token expired")),
    } as unknown as JwtVerificationService;
    const guard = new AuthGuard(
      reflector,
      jwtVerificationService,
      mockApiKeyService(),
      mockSessionService(),
    );

    const request: Record<string, unknown> = {
      header: () => "Bearer expired.token",
    };
    await expect(guard.canActivate(buildContext(request))).rejects.toThrow(
      "Token expired",
    );
  });

  // authentication-methods-plan.md section 16 (Unified Authentication Guard):
  // a bearer value starting with "mcp_" is routed to ApiKeyService instead
  // of JWT verification, and resolves to the same principal shape.
  it("delegates an mcp_-prefixed bearer token to ApiKeyService", async () => {
    const reflector = {
      getAllAndOverride: () => false,
    } as unknown as Reflector;
    const jwtVerificationService = {
      verifyAccessToken: jest.fn(),
    } as unknown as JwtVerificationService;
    const resolvedPrincipal = {
      userId: "user-1",
      organizationId: "org-1",
      role: "MEMBER" as const,
      sessionId: "api-key:key-1",
      email: "user@example.com",
    };
    const apiKeyService = {
      verifyAndResolvePrincipal: jest.fn().mockResolvedValue(resolvedPrincipal),
    } as unknown as ApiKeyService;
    const guard = new AuthGuard(
      reflector,
      jwtVerificationService,
      apiKeyService,
      mockSessionService(),
    );

    const request: Record<string, unknown> = {
      header: () => "Bearer mcp_dev_abc123",
    };
    await expect(guard.canActivate(buildContext(request))).resolves.toBe(true);
    expect(apiKeyService.verifyAndResolvePrincipal).toHaveBeenCalledWith(
      "mcp_dev_abc123",
    );
    expect(jwtVerificationService.verifyAccessToken).not.toHaveBeenCalled();
    expect(request.user).toEqual(resolvedPrincipal);
  });
});
